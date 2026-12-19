import { credentials, loadPackageDefinition, status } from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { EXPENSES_API_URL, GRPC_WAIT_FOR_READY_TIMEOUT } from "./config";
import { UserError } from "./exceptions";
import type { ProtoGrpcType } from "./proto/Expense";
import type { ExpenseInfo } from "./proto/proto/ExpenseInfo";
import type { ExpenseReply } from "./proto/proto/ExpenseReply";
import type { ExpensesClient } from "./proto/proto/Expenses";
import type { NewExpenseRequest } from "./proto/proto/NewExpenseRequest";
import { createLogger, serializeError } from "./utils";

const PROTO_PATH = "./proto/Expense.proto";

// Using 0 as success code was a questionable choice tbh
// TODO: Investigate into using GRPC enums
export enum ResponseCode {
  Success = 0,
  InternalError = 1,
  InvalidPayload = 2,
  InvalidPaymentMethod = 3,
  InvalidCategory = 4,
  InvalidSubcategory = 5,
  InvalidDate = 6,
  InvalidCurrency = 7,
}

export interface GrpcCallContext {
  correlationId?: string;
  source?: string;
}

function isUnavailableError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === status.UNAVAILABLE
  );
}

export class GrpcError extends Error {
  constructor(
    message: string,
    public readonly code: ResponseCode,
    public readonly expenseRequest: NewExpenseRequest,
  ) {
    super(message);
    this.name = "GrpcError";
  }

  getUserMessage(): string {
    switch (this.code) {
      case ResponseCode.InvalidPaymentMethod:
        return `El metodo de pago ${this.expenseRequest.expenseInfo?.paymentMethodName} no existe. Por favor, elige un metodo de pago existente`;
      case ResponseCode.InvalidCategory:
        return `La categoria ${this.expenseRequest.expenseInfo?.categoryName} no existe. Por favor, elige una categoria existente`;
      case ResponseCode.InvalidSubcategory:
        return `La subcategoria ${this.expenseRequest.expenseInfo?.subcategoryName} no existe. Por favor, elige una subcategoria existente`;
      case ResponseCode.InvalidDate:
        return `Error al procesar la fecha ${this.expenseRequest.expenseInfo?.date} de tu mensaje. Recuerda escribirla en el formato correcto: DD/MM/YYYY u atajos como "hoy" o "ayer"`;
      case ResponseCode.InvalidCurrency:
        return `La moneda ${this.expenseRequest.expenseInfo?.currency} no es valida. Por favor, elige una moneda valida (ARS o USD)`;
      default:
        return "Ocurrio un error. Por favor vuelve a intentar";
    }
  }

  static fromResponse(
    response: ExpenseReply,
    expenseRequest: NewExpenseRequest,
  ): GrpcError {
    return new GrpcError(
      response.message || "Incomplete error",
      response.code || ResponseCode.InternalError,
      expenseRequest,
    );
  }
}

export class GrpcService {
  private readonly logger = createLogger(GrpcService.name);
  private readonly protoDescriptor: ProtoGrpcType;

  constructor() {
    const packageDefinition = loadSync(PROTO_PATH, {
      keepCase: true,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    });

    this.protoDescriptor = loadPackageDefinition(
      packageDefinition,
    ) as unknown as ProtoGrpcType;
  }

  init(): Promise<void> {
    return new Promise<void>((resolve) => {
      const client = this.createClient();

      this.logger.info("Waiting for GRPC client to be ready", {
        target: EXPENSES_API_URL,
        timeoutMs: GRPC_WAIT_FOR_READY_TIMEOUT,
      });
      client.waitForReady(Date.now() + GRPC_WAIT_FOR_READY_TIMEOUT, (err) => {
        client.close();

        if (!err) {
          this.logger.info("GRPC client is ready", {
            target: EXPENSES_API_URL,
          });
          resolve();
          return;
        }

        this.logger.error("GRPC client failed to become ready", {
          target: EXPENSES_API_URL,
          timeoutMs: GRPC_WAIT_FOR_READY_TIMEOUT,
          error: serializeError(err),
        });
        process.exit(1);
      });
    });
  }

  addExpense(
    expense: NewExpenseRequest,
    context: GrpcCallContext = {},
  ): Promise<void> {
    const finalExpense = this.trimRequestInfo(expense);
    const startedAt = Date.now();
    const logContext = {
      correlationId: context.correlationId,
      source: context.source,
      target: EXPENSES_API_URL,
      userId: expense.userId,
    };

    this.logger.info("Calling AddExpense gRPC", logContext);

    return new Promise<void>((resolve, reject) => {
      // AddExpense is infrequent and non-idempotent. Use a fresh channel per
      // call so an idle/stale HTTP/2 connection cannot cause ECONNRESET and
      // never retry automatically, which could duplicate an expense.
      const client = this.createClient();

      const finish = (handler: () => void) => {
        client.close();
        handler();
      };

      try {
        client.AddExpense(finalExpense, (err, response) => {
          const durationMs = Date.now() - startedAt;

          if (err) {
            this.logger.error("AddExpense gRPC call failed", {
              ...logContext,
              durationMs,
              error: serializeError(err),
            });

            if (isUnavailableError(err)) {
              finish(() =>
                reject(
                  new UserError(
                    "No pude guardar el gasto porque el servicio de gastos no esta disponible. Por favor intenta nuevamente en unos minutos",
                  ),
                ),
              );
              return;
            }

            finish(() => reject(err));
            return;
          }

          if (!response) {
            this.logger.error("AddExpense gRPC returned no response", {
              ...logContext,
              durationMs,
            });
            finish(() => reject(new Error("Fatal error. No response")));
            return;
          }

          const { code, message } = response as ExpenseReply;

          if (code !== ResponseCode.Success) {
            this.logger.warn("AddExpense rejected by service", {
              ...logContext,
              durationMs,
              responseCode: code,
              responseMessage: message,
            });
            finish(() => reject(GrpcError.fromResponse(response, expense)));
            return;
          }

          this.logger.info("AddExpense succeeded", {
            ...logContext,
            durationMs,
          });
          finish(resolve);
        });
      } catch (error: unknown) {
        client.close();
        reject(error);
      }
    });
  }

  private createClient(): ExpensesClient {
    return new this.protoDescriptor.proto.Expenses(
      EXPENSES_API_URL,
      credentials.createInsecure(),
    );
  }

  private trimRequestInfo(newExpense: NewExpenseRequest): NewExpenseRequest {
    const newObj = structuredClone(newExpense);

    const { expenseInfo } = newObj;

    if (!expenseInfo) {
      throw new Error(`Expense info cannot be undefined: ${newExpense}`);
    }

    type Entry = [keyof ExpenseInfo, unknown];

    // syntax magic
    for (const [key, value] of Object.entries(expenseInfo) as Entry[]) {
      if (typeof value === "string") {
        /*
          The TS compiler is getting confused here
          and is having a hard time realizing that newObj[key] actually
          is supposed to be holding a string
        */
        // @ts-ignore
        expenseInfo[key] = value.trim();
      }
    }

    return newObj;
  }
}
