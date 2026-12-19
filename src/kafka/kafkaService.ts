import {
  type EachMessageHandler,
  type EachMessagePayload,
  Kafka,
} from "kafkajs";
import {
  KAFKA_BROKERS,
  KAFKA_CLIENT_ID,
  KAFKA_CONSUMER_GROUP_ID,
} from "../config";
import { AUTOMATED_EXPENSE_PROMPT_PREFIX } from "../notifications";
import type { PostgresService } from "../postgres/postgresService";
import type { TelegramService } from "../telegram/telegramService";
import {
  createLogger,
  escapeMarkdownV2,
  formatDate,
  serializeError,
} from "../utils";

interface NewExpenseMessage {
  userId: string;
  notificationInfo: {
    app: string;
    vendor: string;
    paymentMethod: string;
    amount: number;
    strTimestamptz: number;
  };
}

/*

{
  "userId": "0195b116-dbc7-754d-a323-c5426596cf86",
  "notificationInfo": {
    "app": "Banco Galicia",
    "vendor": "SOME VENDOR",
    "paymentMethod": "VISA Galicia",
    "amount": 400.45,
    "strTimestamptz": "2025-03-20 14:30:45 PDT"
  }
}

*/

export class KafkaService {
  private readonly logger = createLogger(KafkaService.name);
  private readonly kafka;
  private readonly consumer;
  private readonly handlers: Record<string, EachMessageHandler> = {
    "notification.new": this.newNotificationHandler.bind(this),
  } as const;

  constructor(
    private readonly postgresService: PostgresService,
    private readonly telegramService: TelegramService,
  ) {
    this.kafka = new Kafka({
      clientId: KAFKA_CLIENT_ID,
      brokers: KAFKA_BROKERS,
    });
    this.consumer = this.kafka.consumer({ groupId: KAFKA_CONSUMER_GROUP_ID });
  }

  async init() {
    await this.consumer.connect();

    const topics = Object.keys(this.handlers);

    await Promise.all(
      topics.map(async (topic) => {
        await this.consumer.subscribe({ topic, fromBeginning: false });
        this.logger.info(`Subscribed to topic '${topic}'`);
      }),
    );

    this.logger.info("Starting Kafka listener");
    await this.consumer.run({
      eachMessage: async (payload) => {
        const { topic, partition, message } = payload;
        const handler = this.handlers[topic];

        if (handler === undefined) {
          this.logger.info(`No handler for topic ${topic}`);
          return;
        }

        try {
          await handler(payload);
        } catch (error: unknown) {
          this.logger.error("Fatal error processing Kafka event", {
            topic,
            partition,
            offset: message.offset,
            error: serializeError(error),
          });
        }
      },
    });
  }

  async newNotificationHandler({ message }: EachMessagePayload) {
    const msgStr = message.value?.toString();

    if (msgStr === undefined) {
      this.logger.error(
        `Message value for topic 'notification.new' is undefined`,
      );
      return;
    }

    const kafkaPayload = JSON.parse(msgStr) as NewExpenseMessage;
    const { userId, notificationInfo } = kafkaPayload;

    const telegramUserId =
      await this.postgresService.getTelegramUserIdFromUserId(userId);

    if (telegramUserId === undefined) {
      this.logger.error(
        `Failed to find telegramUserId for related userId ${userId}`,
      );
      return;
    }

    const date = new Date(notificationInfo.strTimestamptz);
    const formattedDate = formatDate(date);

    const msg = [
      `${AUTOMATED_EXPENSE_PROMPT_PREFIX} *${escapeMarkdownV2(notificationInfo.app)}*`,
      "",
      `- *__Nombre:__* ${escapeMarkdownV2(notificationInfo.vendor)}`,
      `- *__Metodo de pago:__* ${escapeMarkdownV2(notificationInfo.paymentMethod)}`,
      "- *__Moneda:__* ARS",
      `- *__Monto:__* ${escapeMarkdownV2(notificationInfo.amount)}`,
      `- *__Fecha:__* ${escapeMarkdownV2(formattedDate)}`,
    ].join("\n");

    const finalMsg = await this.telegramService.sendMessage(
      telegramUserId,
      msg,
      { isMarkdownV2: true },
    );

    await this.postgresService.insertNotification({
      app: kafkaPayload.notificationInfo.app,
      vendor: kafkaPayload.notificationInfo.vendor,
      payment_method: kafkaPayload.notificationInfo.paymentMethod,
      amount: kafkaPayload.notificationInfo.amount,
      user_id: userId,
      telegram_message_id: finalMsg.message_id,
      timestamp: date,
    });
  }
}
