import { Type } from 'class-transformer';
import {
  IsString,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsArray,
  IsIn,
  Matches,
  Min,
  Max,
  MinLength,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class ProvisionIotDeviceDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{4,32}$/, {
    message: 'deviceId phải dài 4-32 ký tự gồm chữ, số, _ hoặc -',
  })
  deviceId: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @IsIn(['WAREHOUSE', 'BRANCH'])
  targetType: 'WAREHOUSE' | 'BRANCH';

  @IsString()
  @MinLength(2)
  @MaxLength(64)
  targetId: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  facilityName?: string;

  @IsNumber()
  @IsOptional()
  @Min(-20)
  @Max(50)
  tempMin?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(80)
  tempMax?: number;

  @IsNumber()
  @IsOptional()
  @Min(10)
  @Max(100)
  humMax?: number;

  @IsNumber()
  @IsOptional()
  @Min(35)
  @Max(100)
  fireThreshold?: number;
}

export class UpdateIotDeviceDto {
  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsIn(['WAREHOUSE', 'BRANCH'])
  @IsOptional()
  targetType?: 'WAREHOUSE' | 'BRANCH';

  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(64)
  targetId?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  facilityName?: string;

  @IsNumber()
  @IsOptional()
  @Min(-20)
  @Max(50)
  tempMin?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(80)
  tempMax?: number;

  @IsNumber()
  @IsOptional()
  @Min(10)
  @Max(100)
  humMax?: number;

  @IsNumber()
  @IsOptional()
  @Min(35)
  @Max(100)
  fireThreshold?: number;

  @IsIn(['ACTIVE', 'REVOKED'])
  @IsOptional()
  status?: 'ACTIVE' | 'REVOKED';
}

export class TelemetryMetricsDto {
  @IsNumber()
  @IsOptional()
  temperature?: number;

  @IsNumber()
  @IsOptional()
  humidity?: number;

  @IsNumber()
  @IsOptional()
  dew_point?: number;

  @IsNumber()
  @IsOptional()
  vpd?: number;
}

export class TelemetryDiagnosticsDto {
  @IsNumber()
  @IsOptional()
  chip_temp?: number;

  @IsNumber()
  @IsOptional()
  cpu_load?: number;

  @IsNumber()
  @IsOptional()
  cpu0?: number;

  @IsNumber()
  @IsOptional()
  cpu1?: number;

  @IsNumber()
  @IsOptional()
  free_heap?: number;

  @IsNumber()
  @IsOptional()
  uptime_sec?: number;

  @IsNumber()
  @IsOptional()
  wifi_rssi?: number;
}

export class TelemetryStatusDto {
  @IsBoolean()
  @IsOptional()
  alert?: boolean;

  @IsBoolean()
  @IsOptional()
  sensor_valid?: boolean;
}

export class TelemetryRecordItemDto {
  @IsNumber()
  @IsOptional()
  timestamp?: number;

  @IsNumber()
  @IsOptional()
  seq?: number;

  @ValidateNested()
  @Type(() => TelemetryMetricsDto)
  @IsOptional()
  metrics?: TelemetryMetricsDto;

  @ValidateNested()
  @Type(() => TelemetryDiagnosticsDto)
  @IsOptional()
  diagnostics?: TelemetryDiagnosticsDto;

  @ValidateNested()
  @Type(() => TelemetryStatusDto)
  @IsOptional()
  status?: TelemetryStatusDto;
}

export class SensorIngestDto {
  @IsString()
  @IsOptional()
  device_id?: string;

  @IsBoolean()
  @IsOptional()
  batch?: boolean;

  @IsNumber()
  @IsOptional()
  count?: number;

  @IsNumber()
  @IsOptional()
  timestamp?: number;

  @IsNumber()
  @IsOptional()
  seq?: number;

  @ValidateNested()
  @Type(() => TelemetryMetricsDto)
  @IsOptional()
  metrics?: TelemetryMetricsDto;

  @ValidateNested()
  @Type(() => TelemetryDiagnosticsDto)
  @IsOptional()
  diagnostics?: TelemetryDiagnosticsDto;

  @ValidateNested()
  @Type(() => TelemetryStatusDto)
  @IsOptional()
  status?: TelemetryStatusDto;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TelemetryRecordItemDto)
  @IsOptional()
  records?: TelemetryRecordItemDto[];
}
