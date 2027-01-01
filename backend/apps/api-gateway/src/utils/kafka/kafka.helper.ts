import { ClientKafka } from '@nestjs/microservices';
import { lastValueFrom, timeout } from 'rxjs';
import { HttpException, HttpStatus } from '@nestjs/common';
import { Kafka } from 'kafkajs';

//File này chứa các hàm tiện ích để xử lý việc đăng ký Kafka Topic, tự động khởi tạo Topic và gửi Message/Bắt lỗi chuẩn.

// Cache ghi nhớ các topic đã được khởi tạo/kiểm tra để chống gọi Kafka Admin lặp lại
export const ensuredTopicsCache = new Set<string>();

/**
 * Tự động tạo trước các Kafka Topic (và topic .reply tương ứng) trên Kafka Broker nếu chưa tồn tại.
 * Giúp tránh lỗi UNKNOWN_TOPIC_OR_PARTITION khi ClientKafka kết nối.
 * Đã tối ưu hóa: Sử dụng Set cache chống gọi lặp và waitForLeaders: false để không block NestJS event loop.
 */
export async function ensureKafkaTopicsExist(topics: string[]) {
  if (!topics || topics.length === 0) return;

  // Lọc chỉ những topic hợp lệ, không rỗng và loại bỏ trùng lặp trong mảng đầu vào
  const uniqueTopics = Array.from(new Set(topics.filter(Boolean)));
  const pendingTopics = uniqueTopics.filter((t) => !ensuredTopicsCache.has(t));
  if (pendingTopics.length === 0) return;

  // Lưu tạm vào cache để tránh các request/module khởi tạo song song gọi trùng lặp; nếu lỗi sẽ xóa khỏi cache để lần sau retry
  pendingTopics.forEach((t) => ensuredTopicsCache.add(t));

  let admin: ReturnType<Kafka['admin']> | null = null;
  let adminConnected = false;
  try {
    const brokers = (process.env.KAFKA_BROKERS || 'localhost:9092').split(',');
    const kafka = new Kafka({
      clientId: 'kafka-topic-admin',
      brokers,
      retry: { initialRetryTime: 500, retries: 5 },
      logLevel: 0,
    });
    admin = kafka.admin();
    await admin.connect();
    adminConnected = true;

    const topicsToCreate = [];
    for (const t of pendingTopics) {
      topicsToCreate.push({ topic: t }, { topic: `${t}.reply` });
    }

    await admin.createTopics({
      topics: topicsToCreate,
      waitForLeaders: false, // Tối ưu: Không block event loop chờ bầu leader, broker tự động xử lý ngầm
    });
  } catch (err: any) {
    // Gỡ khỏi cache khi broker chưa sẵn sàng để lần gọi tiếp theo vẫn tạo lại được topic
    pendingTopics.forEach((t) => ensuredTopicsCache.delete(t));
    console.warn(`[subscribeToKafkaTopics] Cảnh báo kiểm tra topic qua Kafka Admin: ${err.message}`);
  } finally {
    if (admin && adminConnected) {
      try {
        await admin.disconnect();
      } catch {
        // Bỏ qua lỗi khi đóng kết nối admin
      }
    }
  }
}

function getReplyPattern(client: ClientKafka, topic: string): string {
  if (typeof (client as any).getResponsePatternName === 'function') {
    return (client as any).getResponsePatternName(topic);
  }
  return `${topic}.reply`;
}

const pendingKafkaConnections = new WeakMap<ClientKafka, Promise<void>>();
const crashGuardedConsumers = new WeakSet<object>();

/**
 * Gắn listener bắt sự kiện CRASH không thể tự hồi phục (restart === false) của KafkaJS consumer
 * để thoát tiến trình cho Docker (restart: unless-stopped) khởi động lại sạch sẽ thay vì kẹt zombie 504.
 */
export function attachKafkaConsumerCrashGuard(consumer: any, label: string): void {
  if (!consumer || typeof consumer !== 'object' || typeof consumer.on !== 'function') {
    return;
  }
  if (crashGuardedConsumers.has(consumer)) {
    return;
  }
  const crashEvent = consumer.events?.CRASH;
  if (!crashEvent) {
    return;
  }
  crashGuardedConsumers.add(consumer);
  consumer.on(crashEvent, (event: any) => {
    const willRestart = Boolean(event?.payload?.restart);
    const errDetail = event?.payload?.error?.message || event?.payload?.error;
    console.error(`❌ [${label}] KafkaJS consumer CRASH (restart=${willRestart}):`, errDetail);
    if (!willRestart && process.env.NODE_ENV !== 'test') {
      process.exit(1);
    }
  });
}

/**
 * Connects the ClientKafka instance with retry logic if not already connected.
 * Deduplicates concurrent connect() calls on the same client instance (checked BEFORE rawClient.client
 * because NestJS ClientKafka.connect() sets this.client synchronously before awaiting broker handshake).
 * Should be called once after all topics have been pre-subscribed via subscribeToKafkaTopics.
 */
export async function connectKafkaClient(client: ClientKafka, retries = 20, delay = 3000) {
  const existing = pendingKafkaConnections.get(client);
  if (existing) {
    return existing;
  }

  const rawClient = client as any;
  if (rawClient.client) {
    attachKafkaConsumerCrashGuard(rawClient.consumer, rawClient.clientId || 'api-gateway-client');
    return;
  }

  const connectPromise = (async () => {
    for (let i = 0; i < retries; i++) {
      try {
        await client.connect();
        attachKafkaConsumerCrashGuard(rawClient.consumer, rawClient.clientId || 'api-gateway-client');
        return;
      } catch (error: any) {
        const isLastAttempt = i === retries - 1;
        if (isLastAttempt) {
          console.error(`❌ Kafka client failed to connect after ${retries} attempts.`, error);
          throw error;
        }
        try {
          await client.close();
        } catch (e) {}
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  })().finally(() => {
    pendingKafkaConnections.delete(client);
  });

  pendingKafkaConnections.set(client, connectPromise);
  return connectPromise;
}

/**
 * Subscribes to an array of topics for a Kafka client.
 * Registers topics into ClientKafka responsePatterns before connect() is called.
 * Nếu client đã kết nối trước khi gọi hàm này, TUYỆT ĐỐI không giả lập responsePatterns
 * mà ghi log lỗi rõ ràng cho các topic bị bỏ sót để phát hiện ngay race condition.
 * @param client The ClientKafka instance
 * @param topics Array of topic names
 */
export async function subscribeToKafkaTopics(client: ClientKafka, topics: string[], _retries = 20, _delay = 3000) {
  if (!topics || topics.length === 0) return;

  const rawClient = client as any;
  const alreadyConnected = Boolean(rawClient?.client);

  if (alreadyConnected) {
    const missingTopics = topics.filter((topic) => {
      if (!topic) return false;
      const replyPattern = getReplyPattern(client, topic);
      return !Array.isArray(rawClient.responsePatterns) || !rawClient.responsePatterns.includes(replyPattern);
    });
    if (missingTopics.length > 0) {
      console.error(
        `❌ [subscribeToKafkaTopics] Kafka client đã kết nối trước khi đăng ký ${missingTopics.length} reply topic (${missingTopics.join(', ')}). Cần khai báo trước connect() trong AppGatewayModule để tránh 504 Timeout!`,
      );
    }
    return;
  }

  // Đăng ký đồng bộ vào responsePatterns TRƯỚC khi await Kafka Admin để chống race condition
  for (const topic of topics) {
    if (!topic) continue;
    client.subscribeToResponseOf(topic);
  }

  // Đảm bảo topic và reply topic đã tồn tại trên Kafka trước khi Client kết nối
  await ensureKafkaTopicsExist(topics);
}

/**
 * Gửi message qua Kafka theo cơ chế Request-Response và chuẩn hóa xử lý lỗi.
 * Ném NestJS HttpException chuẩn nếu microservice trả về payload lỗi hoặc quá thời gian chờ.
 *
 * @param client Đối tượng ClientKafka dùng để gửi message
 * @param topic Tên topic Kafka đích (ví dụ: "orders.pharmacist.kpi_report")
 * @param data Dữ liệu payload gửi kèm request
 * @param options Cấu hình tuỳ chọn cho riêng lời gọi này:
 *  - `timeoutMs`: thời gian chờ phản hồi tối đa mỗi lần gửi (mặc định 15000ms).
 *    Với các lời gọi nội bộ giữa microservice (nằm trong consumer handler như user-service -> orders-service),
 *    nên đặt thấp hơn `sessionTimeout` của Kafka (ví dụ 8000ms) để tránh block gây mất heartbeat và vòng lặp rebalance.
 *  - `retries`: số lần tự động gửi lại khi lỗi/timeout (mặc định 1 lần).
 *    Tổng thời gian chờ tối đa xấp xỉ `timeoutMs * (retries + 1)`.
 *    Nên truyền `retries: 0` cho lời gọi RPC nối tiếp để fail-fast thay vì treo 30s (15s x 2).
 * @returns Payload phản hồi thành công từ microservice
 */
export async function sendKafkaMessage(
  client: ClientKafka,
  topic: string,
  data: any,
  options?: { timeoutMs?: number; retries?: number },
) {
  try {
    const rawClient = client as any;
    const replyPattern = getReplyPattern(client, topic);
    // Dùng giá trị mặc định 15s và retry 1 lần để tương thích ngược toàn bộ caller cũ
    const timeoutMs = options?.timeoutMs ?? 15000;
    const retries = options?.retries ?? 1;

    // Cảnh báo rõ ràng nếu client đã kết nối nhưng chưa thực sự subscribe topic .reply tương ứng
    if (
      rawClient?.client &&
      Array.isArray(rawClient.responsePatterns) &&
      !rawClient.responsePatterns.includes(replyPattern)
    ) {
      console.error(
        `❌ [API-Gateway][sendKafkaMessage] Reply topic "${replyPattern}" chưa được subscribe trước khi Kafka client kết nối — yêu cầu tới "${topic}" có nguy cơ 504 Timeout!`,
      );
    }

    if (process.env.DEBUG_KAFKA === 'true') {
      console.log(`[API-Gateway][sendKafkaMessage] Diagnostics - topic: "${topic}", client patterns:`, rawClient?.responsePatterns, 'assignments:', Object.keys(rawClient?.consumerAssignments || {}));
      console.log(`[API-Gateway][sendKafkaMessage] Sending to topic "${topic}"`);
    }

    // Chuẩn hóa payload sang JSON thuần (loại bỏ ObjectId/method đặc biệt trước khi đẩy qua Kafka)
    const payload = (data && typeof data === 'object') ? JSON.parse(JSON.stringify(data)) : data;
    const rxjs = require('rxjs');
    const source$ = client.send(topic, payload);
    // Tách nhánh rõ ràng thay vì spread mảng vào pipe(...) để đảm bảo an toàn kiểu TypeScript (tránh lỗi TS2556)
    const piped$ = retries > 0
      ? source$.pipe(rxjs.timeout(timeoutMs), rxjs.retry(retries))
      : source$.pipe(rxjs.timeout(timeoutMs));
    const result: any = await lastValueFrom(piped$);

    if (process.env.DEBUG_KAFKA === 'true') {
      console.log(`[API-Gateway][sendKafkaMessage] Received response from topic "${topic}"`);
    }
    if (result?.error) {
      throw new HttpException(typeof result === 'object' ? result : { message: result }, result.statusCode || 500);
    }

    if (typeof result === 'string') {
      const trimmed = result.trim();
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          return JSON.parse(trimmed);
        } catch {
          try {
            const sanitized = trimmed
              .replace(/new ObjectId\('([a-f0-9]+)'\)/g, '"$1"')
              .replace(/ObjectId\('([a-f0-9]+)'\)/g, '"$1"')
              .replace(/(\w+):/g, '"$1":')
              .replace(/'/g, '"');
            return JSON.parse(sanitized);
          } catch {}
        }
      }
    }

    return result;
  } catch (err: any) {
    if (err instanceof HttpException) {
      if (err.getStatus() < 500) {
        console.warn(`[API-Gateway][sendKafkaMessage] Validation warning on topic "${topic}": ${err.message} (${err.getStatus()})`);
      } else {
        console.error(`[API-Gateway][sendKafkaMessage] Server error on topic "${topic}" (${err.getStatus()}): ${err.message}`, err.stack);
      }
      throw err;
    }

    if (err?.name === 'TimeoutError') {
      console.error(`[API-Gateway][sendKafkaMessage] Exception on topic "${topic}" (${HttpStatus.GATEWAY_TIMEOUT}):`, err?.message || err);
      throw new HttpException(`Microservice timeout on topic "${topic}"`, HttpStatus.GATEWAY_TIMEOUT);
    }

    let message = 'Lỗi hệ thống từ microservice';
    let statusCode = 500;

    try {
      if (typeof err?.message === 'string' && err.message.trim().startsWith('{')) {
        const parsed = JSON.parse(err.message);
        message = parsed?.message || message;
        statusCode = parsed?.statusCode || 500;
      } else if (typeof err?.message === 'string' && err.message.length > 0) {
        message = err.message;
        statusCode = err?.statusCode || 500;
      } else if (err?.error && typeof err.error === 'string') {
        message = err.error;
        statusCode = 500;
      }
    } catch {
      message = err?.message || message;
      statusCode = 500;
    }

    // Ghi log kèm mã lỗi HTTP để dễ đối soát nguyên nhân (4xx vs 5xx)
    console.error(`[API-Gateway][sendKafkaMessage] Exception on topic "${topic}" (${statusCode}):`, message);

    throw new HttpException(message, statusCode);
  }
}
