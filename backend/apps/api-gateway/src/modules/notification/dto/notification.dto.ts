import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterDeviceTokenDto {
  @IsString()
  @MinLength(10)
  @MaxLength(512)
  pushToken: string;

  @IsOptional()
  @IsIn(['android', 'ios', 'web'])
  platform?: 'android' | 'ios' | 'web';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  deviceModel?: string;
}

export class UnregisterDeviceTokenDto {
  @IsString()
  @MinLength(10)
  @MaxLength(512)
  pushToken: string;
}

export class TestPushDto {
  @IsOptional()
  @IsIn(['warehouse', 'branch', 'admin', 'director', 'pharmacist'])
  role?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  body?: string;
}

export class TestIotAlertDto {
  @IsOptional()
  @IsIn(['GSP_WARNING', 'FIRE_EMERGENCY'])
  type?: 'GSP_WARNING' | 'FIRE_EMERGENCY';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  deviceId?: string;
}
