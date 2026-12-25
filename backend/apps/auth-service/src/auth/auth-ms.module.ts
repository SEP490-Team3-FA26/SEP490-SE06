import { Module } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { User, UserSchema } from './user.schema';
import { VerificationToken, VerificationTokenSchema } from './verification-token.schema';
import { AuthService } from './auth.service';
import { AuthMsController } from './auth-ms.controller';
import { SqsEmailService } from '../email/sqs-email.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: VerificationToken.name, schema: VerificationTokenSchema },
    ]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => {
        const secret = process.env.JWT_SECRET || config.get<string>('JWT_SECRET');
        if (!secret) {
          throw new Error('Thiếu biến môi trường bắt buộc JWT_SECRET cho auth-service');
        }
        return {
          secret,
          signOptions: {
            expiresIn: config.get<string>('JWT_EXPIRES_IN', '3600s'),
            issuer: config.get<string>('JWT_ISSUER', 'wdp301-auth'),
            audience: config.get<string>('JWT_AUDIENCE', 'wdp301-api'),
          },
        };
      },
      inject: [ConfigService],
    }),
    ClientsModule.register([
      {
        name: 'KAFKA_CLIENT',
        transport: Transport.KAFKA,
        options: {
          client: {
            clientId: 'auth-service-producer',
            brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
          },
          producerOnlyMode: true,
          producer: { allowAutoTopicCreation: true },
        },
      },
    ]),
  ],
  controllers: [AuthMsController],
  providers: [AuthService, SqsEmailService],
  exports: [AuthService],
})
export class AuthMsModule {}
