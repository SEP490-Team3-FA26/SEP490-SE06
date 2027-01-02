import { Injectable, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Supplier } from './supplier.schema';

@Injectable()
export class SupplierServiceService implements OnModuleInit {
  constructor(
    @InjectModel(Supplier.name) private supplierModel: Model<Supplier>,
  ) {}

  async onModuleInit() {
    try {
      const count = await this.supplierModel.countDocuments().exec();
      if (count === 0) {
        console.log('🌱 Starting to seed suppliers from medicines collection...');
        const medicinesCollection = this.supplierModel.db.collection('medicines');
        
        // Lấy danh sách các category / nhà sản xuất độc nhất từ bảng medicines
        const distinctCategories = await medicinesCollection.distinct('category');
        console.log(`🔍 Found ${distinctCategories.length} distinct categories/manufacturers in medicines.`);

        const defaultSuppliers = distinctCategories.filter(cat => cat).map((categoryName, idx) => {
          const gdpExpiryDate = new Date();
          // Xen kẽ ngày hết hạn chứng nhận GDP (1 năm hoặc 2 năm) để phục vụ test case
          gdpExpiryDate.setFullYear(gdpExpiryDate.getFullYear() + (idx % 3 === 0 ? -1 : 2)); 
          
          return {
            name: categoryName,
            contact_info: `Đại diện kinh doanh của ${categoryName} - SĐT: 09876543${idx % 10} - Email: sales@${categoryName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'supplier'}.com`,
            business_registration_number: `DKKD-${100000 + idx}`,
            gdp_certificate_number: `GDP-${200000 + idx}/HN`,
            gdp_expiry_date: gdpExpiryDate,
            status: 'ACTIVE',
          };
        });

        // Nếu không có medicines nào, dùng fallback mẫu
        if (defaultSuppliers.length === 0) {
          console.log('⚠️ No categories found in medicines. Using fallback suppliers...');
          const fallbackSuppliers = [
            {
              name: 'Dược phẩm Trung ương 1 (CPC1)',
              contact_info: 'Email: cpc1@gmail.com - SĐT: 02438253272',
              business_registration_number: 'BRN-001234',
              gdp_certificate_number: 'GDP-1234/HN',
              gdp_expiry_date: new Date('2028-12-31'),
              status: 'ACTIVE',
            },
            {
              name: 'Dược Hậu Giang (DHG Pharma)',
              contact_info: 'Email: dhg@gmail.com - SĐT: 02923891433',
              business_registration_number: 'BRN-005678',
              gdp_certificate_number: 'GDP-5678/CT',
              gdp_expiry_date: new Date('2028-12-31'),
              status: 'ACTIVE',
            },
            {
              name: 'Traphaco',
              contact_info: 'Email: traphaco@gmail.com - SĐT: 02436811234',
              business_registration_number: 'BRN-009012',
              gdp_certificate_number: 'GDP-9012/HN',
              gdp_expiry_date: new Date('2025-06-01'), // Hết hạn
              status: 'ACTIVE',
            }
          ];
          await this.supplierModel.insertMany(fallbackSuppliers);
        } else {
          await this.supplierModel.insertMany(defaultSuppliers);
        }
        console.log('✅ Seeding suppliers completed.');
      }
    } catch (error) {
      console.error('❌ Failed to seed suppliers:', error);
    }
  }

  async getById(id: string) {
    const supplier = await this.supplierModel.findById(id).exec();
    return supplier;
  }

  async getAll() {
    return await this.supplierModel.find().exec();
  }

  /**
   * Kiểm tra ngày hết hạn chứng nhận GDP theo đầu ngày UTC để đồng bộ giữa tạo/cập nhật NCC, lên đơn PO và Frontend
   */
  private isGdpDateExpired(gdpExpiryDate: Date | string): boolean {
    const expiry = new Date(gdpExpiryDate);
    const now = new Date();
    const startOfTodayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return expiry.getTime() < startOfTodayUtc;
  }

  /**
   * Kiểm tra chứng nhận GDP còn hiệu lực khi nhà cung cấp ở trạng thái ACTIVE (vẫn cho phép INACTIVE/SUSPENDED)
   */
  private assertGdpNotExpiredForActive(status: string, gdpExpiryDate: any) {
    if (status !== 'ACTIVE') return;
    if (!gdpExpiryDate) {
      throw new RpcException({
        statusCode: 400,
        message: 'Ngày hết hạn chứng nhận GDP là bắt buộc khi kích hoạt nhà cung cấp (ACTIVE)',
      });
    }
    const expiry = new Date(gdpExpiryDate);
    if (Number.isNaN(expiry.getTime())) {
      throw new RpcException({
        statusCode: 400,
        message: 'Ngày hết hạn chứng nhận GDP không hợp lệ',
      });
    }
    if (this.isGdpDateExpired(expiry)) {
      throw new RpcException({
        statusCode: 400,
        message: 'Không thể đặt trạng thái ACTIVE cho nhà cung cấp đã hết hạn chứng nhận GDP',
      });
    }
  }

  async create(data: any) {
    const effectiveStatus = data?.status || 'ACTIVE';
    this.assertGdpNotExpiredForActive(effectiveStatus, data?.gdp_expiry_date);
    try {
      const newSupplier = new this.supplierModel({ ...data, status: effectiveStatus });
      return await newSupplier.save();
    } catch (err: any) {
      if (err?.name === 'ValidationError' || err?.name === 'CastError') {
        throw new RpcException({ statusCode: 400, message: err.message });
      }
      throw err;
    }
  }

  async update(id: string, data: any) {
    const existing = await this.supplierModel.findById(id).exec();
    if (!existing) {
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy nhà cung cấp với ID: ${id}`,
      });
    }

    // Lọc bỏ khóa bắt đầu bằng "$", chứa "." hoặc "_id" để chống operator injection qua Kafka payload
    const safeUpdate: Record<string, any> = {};
    for (const [k, v] of Object.entries(data || {})) {
      if (k === '_id' || k.startsWith('$') || k.includes('.')) continue;
      safeUpdate[k] = v;
    }

    const effectiveStatus = safeUpdate.status ?? existing.status;
    const effectiveExpiry = safeUpdate.gdp_expiry_date ?? existing.gdp_expiry_date;
    // Chỉ chặn khi kết quả sau cập nhật là ACTIVE mà GDP hết hạn; chuyển sang INACTIVE vẫn được phép
    this.assertGdpNotExpiredForActive(effectiveStatus, effectiveExpiry);

    try {
      return await this.supplierModel
        .findByIdAndUpdate(id, { $set: safeUpdate }, { new: true, runValidators: true })
        .exec();
    } catch (err: any) {
      if (err?.name === 'ValidationError' || err?.name === 'CastError') {
        throw new RpcException({ statusCode: 400, message: err.message });
      }
      throw err;
    }
  }

  async delete(id: string) {
    const deleted = await this.supplierModel.findByIdAndDelete(id).exec();
    if (!deleted) {
      throw new NotFoundException(`Nhà cung cấp ID ${id} không tồn tại để xóa!`);
    }
    return { success: true, message: `Đã xóa thành công nhà cung cấp ${id}` };
  }

  async validateSupplierForOrder(supplierId: string): Promise<boolean> {
    const supplier = await this.supplierModel.findById(supplierId);
    if (!supplier) {
      throw new NotFoundException('Không tìm thấy Nhà cung cấp');
    }

    if (supplier.status !== 'ACTIVE') {
      throw new BadRequestException('Nhà cung cấp hiện không hoạt động');
    }

    // So sánh theo cùng mốc đầu ngày UTC với hàm assertGdpNotExpiredForActive
    if (supplier.gdp_expiry_date && this.isGdpDateExpired(supplier.gdp_expiry_date)) {
      throw new BadRequestException('Hồ sơ GDP của Nhà cung cấp đã hết hạn. Hệ thống chặn không cho lên đơn nhập hàng.');
    }

    return true;
  }
}
