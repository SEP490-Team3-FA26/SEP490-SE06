import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Notification, NotificationSchema } from './notification.schema';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { DeviceToken, DeviceTokenSchema } from './schemas/device-token.schema';
import { IotAlert, IotAlertSchema } from './schemas/iot-alert.schema';
import { SensorStation, SensorStationSchema } from './schemas/sensor-station.schema';
import { PushNotificationService } from './push-notification.service';
import { IotDeviceService } from './iot-device.service';
import { IotPkiService } from '../../utils/security/iot-pki.service';
import { RedisModule } from '../redis/redis.module';
import { WebsocketModule } from '../websocket/websocket.module';

@Module({
  imports: [
    RedisModule,
    forwardRef(() => WebsocketModule),
    MongooseModule.forFeature([
      { name: Notification.name, schema: NotificationSchema },
      { name: DeviceToken.name, schema: DeviceTokenSchema },
      { name: IotAlert.name, schema: IotAlertSchema },
      { name: SensorStation.name, schema: SensorStationSchema },
    ]),
  ],
  controllers: [NotificationController],
  providers: [NotificationService, PushNotificationService, IotPkiService, IotDeviceService],
  exports: [NotificationService, PushNotificationService, IotPkiService, IotDeviceService],
})
export class NotificationModule {}
