import {
  IsString,
  IsNumber,
  IsOptional,
  IsIn,
  Matches,
  Min,
  Max,
  MinLength,
  MaxLength,
  IsUrl,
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
}

export class EnrollRequestDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{4,32}$/, {
    message: 'deviceId không hợp lệ',
  })
  deviceId: string;

  @IsString()
  @MinLength(64)
  @MaxLength(4096)
  csrPem: string;

  @IsString()
  @IsOptional()
  @MaxLength(32)
  fwVersion?: string;
}

export class ApproveEnrollDto {
  @IsString()
  @Matches(/^[A-Fa-f0-9-]{16,24}$/, {
    message: 'fingerprint bắt buộc và phải đúng định dạng SHA-256 SPKI (16 ký tự hex)',
  })
  fingerprint: string;
}

export class TriggerOtaDto {
  @IsString()
  @Matches(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, {
    message: 'version phải tuân thủ định dạng SemVer (ví dụ: 5.0.1)',
  })
  version: string;

  @IsString()
  @IsUrl({ protocols: ['https'], require_protocol: true, require_tld: true })
  @MaxLength(1024)
  url: string;

  @IsString()
  @Matches(/^[a-fA-F0-9]{64}$/, {
    message: 'sha256 phải là chuỗi 64 ký tự hex hợp lệ',
  })
  sha256: string;

  @IsString()
  @MinLength(64)
  @MaxLength(256)
  signature: string;
}
