import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') {
      return true;
    }
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredRoles) {
      return true;
    }
    const { user } = context.switchToHttp().getRequest();
    if (!user || !user.role) {
      throw new ForbiddenException('Không tìm thấy thông tin quyền truy cập.');
    }
    const userRole = (user.role || '').toLowerCase();
    const effectiveRoles = [userRole];
    // Ban Giám Đốc (director / head_branch) được kế thừa toàn bộ quyền của Quản lý chi nhánh (branch)
    if (userRole === 'director' || userRole === 'head_branch') {
      effectiveRoles.push('director', 'head_branch', 'branch');
    }
    const hasRole = requiredRoles.some(r => effectiveRoles.includes(r.toLowerCase()));
    if (!hasRole) {
      throw new ForbiddenException('Bạn không có quyền thực hiện thao tác này.');
    }
    return hasRole;
  }
}
