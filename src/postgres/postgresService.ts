import postgres from "postgres";
import type { ExpenseCatalog } from "../ai/types";
import { DB_MAX_CONNECTIONS, DB_URL } from "../config";
import { createLogger } from "../utils";

export interface Notification {
  user_id: string;
  telegram_message_id: number;
  app: string;
  vendor: string;
  payment_method: string;
  amount: number;
  timestamp: Date;
}

export class PostgresService {
  private readonly logger = createLogger(PostgresService.name);
  private readonly sql;

  constructor() {
    this.logger.info("Starting service");
    this.sql = postgres(DB_URL, {
      max: DB_MAX_CONNECTIONS,
    });
  }

  async init() {
    await this.sql`SELECT COUNT(*) FROM users LIMIT 1`;
    this.logger.info("Succesfully connected to database");
  }

  async getUserFromTelegramUserId(
    telegramUserId: number,
  ): Promise<string | undefined> {
    const ret = await this
      .sql`SELECT user_id FROM public.telegram_user_info WHERE telegram_user_id = ${telegramUserId} LIMIT 1`;

    const row = ret[0] as { user_id: string } | undefined;
    return row?.user_id;
  }

  async getTelegramUserIdFromUserId(
    userId: string,
  ): Promise<string | undefined> {
    const ret = await this
      .sql`SELECT telegram_user_id FROM public.telegram_user_info WHERE user_id = ${userId} LIMIT 1`;

    const row = ret[0] as { telegram_user_id: string } | undefined;
    return row?.telegram_user_id;
  }

  async getExpenseCatalog(userId: string): Promise<ExpenseCatalog> {
    const [paymentMethodRows, categoryRows] = await Promise.all([
      this
        .sql`SELECT name FROM public.payment_method WHERE user_id = ${userId} ORDER BY name`,
      this.sql`
        SELECT c.name AS category_name, s.name AS subcategory_name
        FROM public.category c
        LEFT JOIN public.subcategory s ON s.category_id = c.id
        WHERE c.user_id = ${userId}
        ORDER BY c.name, s.name
      `,
    ]);

    const categories = new Map<string, string[]>();

    for (const row of categoryRows as unknown as {
      category_name: string;
      subcategory_name: string | null;
    }[]) {
      const subcategories = categories.get(row.category_name) ?? [];

      if (row.subcategory_name !== null) {
        subcategories.push(row.subcategory_name);
      }

      categories.set(row.category_name, subcategories);
    }

    return {
      paymentMethods: (paymentMethodRows as unknown as { name: string }[]).map(
        (row) => row.name,
      ),
      categories: [...categories].map(([name, subcategories]) => ({
        name,
        subcategories,
      })),
    };
  }

  async getNotification(
    userId: string,
    telegramMessageId: number,
  ): Promise<Notification | undefined> {
    const ret = await this.sql`
      SELECT user_id, telegram_message_id, app, vendor, payment_method, amount, timestamp
      FROM public.notifications
      WHERE user_id = ${userId} AND telegram_message_id = ${telegramMessageId}
      LIMIT 1
    `;

    const row = ret[0] as Notification | undefined;
    return row;
  }

  async insertNotification(notification: Notification): Promise<void> {
    await this.sql`INSERT INTO public.notifications ${this.sql(
      notification,
      "user_id",
      "amount",
      "app",
      "payment_method",
      "telegram_message_id",
      "vendor",
      "timestamp",
    )}`;
  }

  async deleteNotification(userId: string, telegramMessageId: number) {
    await this
      .sql`DELETE FROM public.notifications WHERE user_id = ${userId} AND telegram_message_id = ${telegramMessageId}`;
  }
}
