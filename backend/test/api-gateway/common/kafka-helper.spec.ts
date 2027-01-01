import {
  connectKafkaClient,
  ensureKafkaTopicsExist,
  ensuredTopicsCache,
  subscribeToKafkaTopics,
} from '../../../apps/api-gateway/src/utils/kafka/kafka.helper';
import { Kafka } from 'kafkajs';

jest.mock('kafkajs');

describe('KafkaHelper - ensureKafkaTopicsExist [Test-Coupled Mandate]', () => {
  let mockAdmin: any;
  let mockKafka: any;

  beforeEach(() => {
    jest.clearAllMocks();
    ensuredTopicsCache.clear();

    mockAdmin = {
      connect: jest.fn().mockResolvedValue(undefined),
      createTopics: jest.fn().mockResolvedValue(true),
      disconnect: jest.fn().mockResolvedValue(undefined),
    };

    mockKafka = {
      admin: jest.fn().mockReturnValue(mockAdmin),
    };

    (Kafka as unknown as jest.Mock).mockImplementation(() => mockKafka);
  });

  describe('[Normal Values] - Luồng chuẩn & Tối ưu hóa Cache', () => {
    it('phải tạo topic và reply topic tương ứng với cờ waitForLeaders: false', async () => {
      const topics = ['inventory.product.create', 'user.profile.update'];

      await ensureKafkaTopicsExist(topics);

      expect(mockKafka.admin).toHaveBeenCalledTimes(1);
      expect(mockAdmin.connect).toHaveBeenCalledTimes(1);
      expect(mockAdmin.createTopics).toHaveBeenCalledWith({
        topics: [
          { topic: 'inventory.product.create' },
          { topic: 'inventory.product.create.reply' },
          { topic: 'user.profile.update' },
          { topic: 'user.profile.update.reply' },
        ],
        waitForLeaders: false,
      });
      expect(mockAdmin.disconnect).toHaveBeenCalledTimes(1);

      // Kiểm tra cache đã được lưu
      expect(ensuredTopicsCache.has('inventory.product.create')).toBe(true);
      expect(ensuredTopicsCache.has('user.profile.update')).toBe(true);
    });

    it('không được gọi lại Kafka Admin nếu tất cả topics đã có trong cache (Chống nghẽn CPU/Network)', async () => {
      const topics = ['order.checkout.create'];

      // Lần gọi 1: Chưa có trong cache -> Gọi Kafka Admin
      await ensureKafkaTopicsExist(topics);
      expect(mockAdmin.createTopics).toHaveBeenCalledTimes(1);

      // Lần gọi 2: Đã có trong cache -> Bỏ qua ngay lập tức, không gọi admin
      await ensureKafkaTopicsExist(topics);
      expect(mockAdmin.createTopics).toHaveBeenCalledTimes(1); // Vẫn chỉ là 1 lần
    });
  });

  describe('[Boundary Values] - Giá trị biên & Dữ liệu đặc thù', () => {
    it('phải kết thúc an toàn khi truyền mảng rỗng []', async () => {
      await ensureKafkaTopicsExist([]);

      expect(mockKafka.admin).not.toHaveBeenCalled();
      expect(mockAdmin.createTopics).not.toHaveBeenCalled();
    });

    it('phải lọc bỏ các topic rỗng hoặc trùng lặp trong cùng danh sách', async () => {
      const topics = ['inventory.item.get', '', 'inventory.item.get'];

      await ensureKafkaTopicsExist(topics as string[]);

      expect(mockAdmin.createTopics).toHaveBeenCalledWith({
        topics: [
          { topic: 'inventory.item.get' },
          { topic: 'inventory.item.get.reply' },
        ],
        waitForLeaders: false,
      });
      expect(ensuredTopicsCache.size).toBe(1);
    });
  });

  describe('[Abnormal Values] - Dữ liệu bất thường & Xử lý sự cố Kafka', () => {
    it('phải bắt lỗi ngoại lệ an toàn khi Kafka Admin connect bị lỗi, không làm sập ứng dụng', async () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      mockAdmin.connect.mockRejectedValueOnce(new Error('Connection timeout to broker kafka:29092'));

      await expect(ensureKafkaTopicsExist(['critical.topic'])).resolves.not.toThrow();

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('[subscribeToKafkaTopics] Cảnh báo kiểm tra topic qua Kafka Admin: Connection timeout'),
      );
      consoleSpy.mockRestore();
    });

    it('phải xử lý an toàn khi admin.createTopics gặp lỗi từ broker, đóng kết nối admin và cho phép retry', async () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      mockAdmin.createTopics.mockRejectedValueOnce(new Error('Topic exists or Broker failure'));

      await expect(ensureKafkaTopicsExist(['failure.topic'])).resolves.not.toThrow();

      expect(mockAdmin.disconnect).toHaveBeenCalledTimes(1);
      expect(ensuredTopicsCache.has('failure.topic')).toBe(false);
      consoleSpy.mockRestore();
    });
  });

  describe('subscribeToKafkaTopics & connectKafkaClient [Anti-Race & Anti-Silent-504]', () => {
    it('phải đăng ký subscribeToResponseOf đồng bộ trước khi gọi Kafka Admin khi client chưa connect', async () => {
      const order: string[] = [];
      const mockClient: any = {
        client: null,
        responsePatterns: [],
        subscribeToResponseOf: jest.fn((t: string) => {
          order.push(`sub:${t}`);
          mockClient.responsePatterns.push(`${t}.reply`);
        }),
      };
      mockAdmin.createTopics.mockImplementation(async () => {
        order.push('admin:createTopics');
        return true;
      });

      await subscribeToKafkaTopics(mockClient, ['inventory.sensor.get_latest']);

      expect(mockClient.subscribeToResponseOf).toHaveBeenCalledWith('inventory.sensor.get_latest');
      expect(order).toEqual(['sub:inventory.sensor.get_latest', 'admin:createTopics']);
    });

    it('KHÔNG được giả lập responsePatterns khi client đã kết nối trước — phải báo lỗi rõ ràng cho topic bị thiếu', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const mockClient: any = {
        client: { connected: true },
        responsePatterns: ['inventory.medicine.list.reply'],
        consumerAssignments: {},
        subscribeToResponseOf: jest.fn(),
      };

      await subscribeToKafkaTopics(mockClient, [
        'inventory.medicine.list',
        'inventory.reports.forecast_dataset',
      ]);

      expect(mockClient.subscribeToResponseOf).not.toHaveBeenCalled();
      expect(mockClient.responsePatterns).toEqual(['inventory.medicine.list.reply']);
      expect(mockClient.consumerAssignments['inventory.reports.forecast_dataset.reply']).toBeUndefined();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('inventory.reports.forecast_dataset'),
      );
      errorSpy.mockRestore();
    });

    it('không báo lỗi nếu topic đã nằm sẵn trong responsePatterns khi client đã connect', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const mockClient: any = {
        client: { connected: true },
        responsePatterns: ['inventory.sensor.get_latest.reply'],
        subscribeToResponseOf: jest.fn(),
      };

      await subscribeToKafkaTopics(mockClient, ['inventory.sensor.get_latest']);

      expect(errorSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    it('connectKafkaClient phải gộp các lời gọi connect() song song và chờ hoàn tất ngay cả khi ClientKafka gán this.client đồng bộ', async () => {
      let resolveConnect!: () => void;
      let p2Resolved = false;
      const mockConsumer = {
        events: { CRASH: 'consumer.crash' },
        on: jest.fn(),
      };
      const mockClient: any = {
        client: null,
        clientId: 'test-gw-client',
        consumer: mockConsumer,
        connect: jest.fn(() => {
          // Mô phỏng đúng hành vi thật của NestJS ClientKafka.connect(): gán this.client đồng bộ trước khi await
          mockClient.client = { connected: false };
          return new Promise<void>((resolve) => {
            resolveConnect = () => {
              mockClient.client.connected = true;
              resolve();
            };
          });
        }),
        close: jest.fn().mockResolvedValue(undefined),
      };

      const p1 = connectKafkaClient(mockClient, 3, 10);
      const p2 = connectKafkaClient(mockClient, 3, 10).then(() => {
        p2Resolved = true;
      });

      // p2 KHÔNG được resolve sớm trước khi p1 hoàn tất bắt tay Kafka
      await Promise.resolve();
      expect(p2Resolved).toBe(false);

      resolveConnect();
      await Promise.all([p1, p2]);

      expect(p2Resolved).toBe(true);
      expect(mockClient.connect).toHaveBeenCalledTimes(1);
      expect(mockConsumer.on).toHaveBeenCalledTimes(1);
      expect(mockConsumer.on).toHaveBeenCalledWith('consumer.crash', expect.any(Function));
    });
  });
});
