import { Module, forwardRef } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AppWebsocketGateway } from './websocket.gateway';
import { WebsocketController } from './websocket.controller';
import { SseService } from './sse.service';
import { SseController } from './sse.controller';
import { NotificationModule } from '../notification/notification.module';

@Module({
  imports: [
    forwardRef(() => NotificationModule),
    // Đồng bộ cấu hình JWT (fail-closed secret + verify issuer/audience) với JwtStrategy & AppGatewayModule
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => {
        const secret = process.env.JWT_SECRET || config.get<string>('JWT_SECRET');
        if (!secret) {
          throw new Error('Thiếu biến môi trường bắt buộc JWT_SECRET cho WebsocketModule');
        }
        const issuer = config.get<string>('JWT_ISSUER', 'wdp301-auth');
        const audience = config.get<string>('JWT_AUDIENCE', 'wdp301-api');
        return {
          secret,
          signOptions: {
            expiresIn: config.get<string>('JWT_EXPIRES_IN', '3600s'),
            issuer,
            audience,
          },
          verifyOptions: {
            issuer,
            audience,
          },
        };
      },
      inject: [ConfigService],
    }),
  ],
  providers: [AppWebsocketGateway, SseService],
  controllers: [WebsocketController, SseController],
  exports: [AppWebsocketGateway, SseService],
})
export class WebsocketModule {}

