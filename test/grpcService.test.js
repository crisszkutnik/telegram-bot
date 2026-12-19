const test = require("node:test");
const assert = require("node:assert/strict");
const grpc = require("@grpc/grpc-js");
const { loadSync } = require("@grpc/proto-loader");

const packageDefinition = loadSync("./proto/Expense.proto", {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});
const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);

const USER_ID = "29a4d4c0-7f4e-4d0a-8a4c-7a09bf3b6c1e";
const expense = {
  userId: USER_ID,
  expenseInfo: {
    name: "Cafe",
    currency: "ARS",
    amount: 1500,
    categoryName: "Comida",
    paymentMethodName: "Efectivo",
    date: "2026-12-19",
  },
};

test("GrpcService sends AddExpense on fresh channels and maps unavailable errors", async () => {
  const receivedRequests = [];
  const server = new grpc.Server();
  server.addService(protoDescriptor.proto.Expenses.service, {
    AddExpense(call, callback) {
      receivedRequests.push(call.request);
      callback(null, { code: 0, message: "success" });
    },
  });

  const port = await new Promise((resolve, reject) => {
    server.bindAsync(
      "127.0.0.1:0",
      grpc.ServerCredentials.createInsecure(),
      (error, boundPort) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(boundPort);
      },
    );
  });

  process.env.EXPENSES_API_URL = `127.0.0.1:${port}`;
  process.env.KAFKA_BROKERS = "localhost:9092";

  try {
    const { GrpcService } = require("../dist/grpcService");
    const { UserError } = require("../dist/exceptions");
    const service = new GrpcService();

    await service.init();

    await service.addExpense(expense, {
      correlationId: "call-1",
      source: "test",
    });
    await service.addExpense(expense, {
      correlationId: "call-2",
      source: "test",
    });

    assert.equal(receivedRequests.length, 2);
    assert.equal(receivedRequests[0].userId, USER_ID);
    assert.equal(receivedRequests[0].expenseInfo.name, "Cafe");
    assert.equal(receivedRequests[0].expenseInfo.amount, 1500);

    await new Promise((resolve) => server.tryShutdown(resolve));

    await assert.rejects(
      () => service.addExpense(expense, { correlationId: "call-3" }),
      (error) => {
        assert.ok(error instanceof UserError);
        assert.match(error.message, /servicio de gastos no esta disponible/);
        return true;
      },
    );
  } finally {
    server.forceShutdown();
  }
});
