import React, { useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { Logo } from "../components/ui/Logo";
import { LanguageSwitcher } from "../components/common/LanguageSwitcher";

export function AuthLayout() {
  const [mousePos, setMousePos] = useState({ x: -1000, y: -1000 });
  const location = useLocation();
  const isRegisterPage = location.pathname.includes("/register");

  // Khóa cuộn toàn trang (bao gồm hiệu ứng nảy rubber-band trên macOS) khi không ở trang đăng ký
  useEffect(() => {
    if (isRegisterPage) return;

    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;

    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";
    document.body.style.overscrollBehavior = "none";

    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
    };
  }, [isRegisterPage]);

  const handleMouseMove = (e: React.MouseEvent) => {
    setMousePos({ x: e.clientX, y: e.clientY });
  };

  return (
    <div
      className={`${
        isRegisterPage
          ? "min-h-[100dvh] p-4 sm:p-6 lg:p-8 relative"
          : "fixed inset-0 h-[100dvh] p-3 sm:p-4 overscroll-none"
      } w-full bg-[#faf8ff] flex items-center justify-center overflow-hidden`}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => setMousePos({ x: -1000, y: -1000 })}
    >
      {/* Nền lưới chấm tĩnh */}
      <div 
        className="absolute inset-0 z-0 pointer-events-none"
        style={{ 
          backgroundImage: "radial-gradient(#e2e8f0 1.5px, transparent 1.5px)", 
          backgroundSize: "24px 24px"
        }}
      />

      {/* Nền lưới chấm tương tác theo chuột */}
      <div 
        className="absolute inset-0 z-0 pointer-events-none transition-opacity duration-300"
        style={{ 
          backgroundImage: "radial-gradient(#0057cd 2px, transparent 2px)", 
          backgroundSize: "24px 24px",
          opacity: 0.8,
          maskImage: `radial-gradient(circle 200px at ${mousePos.x}px ${mousePos.y}px, black 10%, transparent 80%)`,
          WebkitMaskImage: `radial-gradient(circle 200px at ${mousePos.x}px ${mousePos.y}px, black 10%, transparent 80%)`
        }}
      />
      
      {/* Nút chuyển ngôn ngữ VI / EN đặt ở góc trên bên phải để không chiếm chiều cao form đăng nhập */}
      <div className="absolute top-4 right-4 z-20">
        <LanguageSwitcher variant="light" />
      </div>

      {/* Hiệu ứng ánh sáng nền */}
      <div className="absolute top-1/4 left-1/4 w-64 h-64 bg-blue-400/10 rounded-full blur-[80px] pointer-events-none"></div>
      <div className="absolute bottom-1/4 right-1/4 w-64 h-64 bg-purple-400/10 rounded-full blur-[80px] pointer-events-none"></div>

      <div className={`w-full ${isRegisterPage ? "max-w-xl sm:max-w-2xl" : "max-w-md sm:max-w-[460px]"} flex flex-col items-center relative z-10 transition-all duration-300`}>
        {/* Thu gọn khoảng cách logo ở trang đăng nhập để vừa khít 1 màn hình không cần cuộn */}
        <div className={`${isRegisterPage ? "mb-6 p-5" : "mb-4 px-5 py-3.5"} bg-white/80 rounded-3xl shadow-sm border border-white backdrop-blur-md`}>
          <Logo layout="vertical" size={isRegisterPage ? "xl" : "lg"} textClassName={isRegisterPage ? "text-2xl sm:text-3xl" : "text-2xl"} />
        </div>

        <div className={`w-full bg-white/95 backdrop-blur-xl shadow-2xl shadow-blue-900/5 rounded-[2rem] border border-white/80 ${isRegisterPage ? "p-6 sm:p-10" : "p-5 sm:p-6"} relative`}>
          <Outlet />
        </div>
      </div>
    </div>
  );
}
