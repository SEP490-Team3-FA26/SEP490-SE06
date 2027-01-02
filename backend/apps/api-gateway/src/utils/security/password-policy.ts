// Chính sách mật khẩu mạnh và định dạng OTP 2FA dùng chung cho toàn bộ API Gateway DTOs
export const STRONG_PASSWORD_REGEX =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,100}$/;

export const STRONG_PASSWORD_MESSAGE =
  'Mật khẩu phải có ít nhất 8 ký tự, bao gồm chữ hoa, chữ thường, chữ số và ký tự đặc biệt';

export const OTP_6_DIGITS_REGEX = /^\d{6}$/;

export const OTP_6_DIGITS_MESSAGE = 'Mã xác thực 2FA (OTP) phải gồm đúng 6 chữ số';
