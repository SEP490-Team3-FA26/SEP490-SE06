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
    // Phân cấp kế thừa một chiều (least privilege):
    // director kế thừa head_branch và branch; head_branch chỉ kế thừa branch (không kế thừa ngược director)
    if (userRole === 'director') {
      effectiveRoles.push('head_branch', 'branch');
    } else if (userRole === 'head_branch') {
      effectiveRoles.push('branch');
    }
    const hasRole = requiredRoles.some(r => effectiveRoles.includes(r.toLowerCase()));
    if (!hasRole) {
      throw new ForbiddenException('Bạn không có quyền thực hiện thao tác này.');
    }
    return hasRole;
  }
}
