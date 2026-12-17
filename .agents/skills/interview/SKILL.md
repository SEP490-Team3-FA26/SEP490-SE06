---
name: interview
description: Hướng dẫn ôn luyện phỏng vấn kỹ thuật theo cấu trúc STAR (Situation, Task, Action, Result) dựa trên các task, kiến trúc và mã nguồn thực tế trong dự án WDP301. Kích hoạt khi gõ /interview hoặc khi người dùng hỏi luyện phỏng vấn, trả lời câu hỏi kỹ thuật gắn với dự án WDP301.
---

# Kỹ Năng Ôn Luyện Phỏng Vấn Theo Cấu Trúc STAR (`/interview`)

> **Mục tiêu:** Biến mọi task, bug fix, refactor và kiến thức kỹ thuật trong dự án **WDP301** (Hệ thống chuỗi nhà thuốc Microservices: API Gateway + Kafka + Redis + MongoDB + React 19 Web + Expo Mobile) thành câu trả lời phỏng vấn mạch lạc, thực tế và thuyết phục theo chuẩn **STAR**.

---

## 1. Quy Trình Thực Thi Khi Được Kích Hoạt

Khi người dùng gõ `/interview` hoặc đặt câu hỏi ôn luyện phỏng vấn:

### Bước 1: Xác định chủ đề / Task trọng tâm
- Nếu người dùng nêu rõ task hoặc chủ đề (ví dụ: *"Hỏi về chống tràn tải Kafka 1MB"*, *"Task tối ưu query MongoDB"*, *"ES6 Module trong frontend"*), lấy trực tiếp chủ đề đó.
- Nếu người dùng chỉ gõ `/interview` chung chung hoặc nói *"chọn 1 task trong WDP301"*: kiểm tra nhanh `git log -n 10 --oneline` hoặc các tài liệu task trong `/Users/tranhongphuoc/memory-WDP/memorry/` để chọn một task tiêu biểu và hỏi/trình bày cho người dùng.

### Bước 2: Đối chiếu dữ kiện thực tế trong `/Users/tranhongphuoc/WDP301`
- Tìm kiếm nhanh file, schema, controller, service hoặc commit liên quan trong workspace `/Users/tranhongphuoc/WDP301` để đảm bảo **mọi tên file, công nghệ, luồng xử lý đều bám sát code thật**, tuyệt đối không bịa đặt chi tiết không có trong dự án.
- Nếu câu hỏi là khái niệm nền tảng (ví dụ: ES6 Module, Redis Cache-Aside, Event-Driven, Index MongoDB), hãy giải thích ngắn gọn bản chất (2–3 câu) rồi **liên hệ trực tiếp vào một bài toán/task thực tế trong WDP301** để dựng thành câu chuyện STAR.

### Bước 3: Trình bày câu trả lời theo cấu trúc STAR
Đảm bảo văn phong **tự nhiên như đang nói chuyện trực tiếp với interviewer**, độ dài nói trôi chảy trong khoảng **1–2 phút**, chia 4 phần rõ ràng:

1. **S — Situation (Bối cảnh):**
   - Giới thiệu ngắn gọn ngữ cảnh dự án WDP301 (chuỗi nhà thuốc, kiến trúc Microservices giao tiếp qua Kafka, Redis, MongoDB, Web/Mobile).
   - Nêu vấn đề, bài toán nghiệp vụ hoặc sự cố thực tế đã gặp (ví dụ: nguy cơ `HTTP 504` do payload Kafka > 1MB, blocking sort tốn RAM trên MongoDB, đồng bộ trạng thái bất đồng bộ HTTP `202 Accepted`, v.v.).
2. **T — Task (Nhiệm vụ):**
   - Nêu rõ vai trò và mục tiêu cụ thể bạn được giao xử lý trong task đó, cùng các ràng buộc phải tuân thủ (hiệu năng, bảo mật RBAC, tính nhất quán dữ liệu, deadline/chuẩn test).
3. **A — Action (Hành động):**
   - Trình bày **từng bước kỹ thuật cụ thể bạn đã trực tiếp làm** (thiết kế schema/index, phân trang `page`/`limit` + `.lean()`, xử lý Kafka `emit`/`send`, Redis Cache-Aside + Cache Eviction, kiểm tra ObjectId, viết unit test 3 nhóm `[Normal]`, `[Boundary]`, `[Abnormal]`).
   - Nhấn mạnh **tại sao** chọn giải pháp đó thay vì cách làm thông thường.
4. **R — Result (Kết quả):**
   - Nêu kết quả đạt được (tránh lỗi crash/timeout, giảm tải DB/mạng, đáp ứng chuẩn review/test, hệ thống chạy ổn định trên dev/staging). Chỉ nêu các số liệu/kết quả có thật hoặc tác động kỹ thuật rõ ràng.

---

## 2. Phần Bổ Sung Sau Mỗi Câu Trả Lời STAR

Ngay dưới phần STAR, luôn kèm thêm:
- **Tóm tắt nhanh 30 giây (Elevator Pitch):** 2–3 câu rút gọn phòng trường hợp interviewer muốn nghe ngắn.
- **Câu hỏi xoáy hay gặp (Follow-up Questions):** Liệt kê **2–3 câu hỏi đào sâu** mà interviewer thường hỏi tiếp sau câu chuyện STAR đó, kèm **gợi ý hướng trả lời ngắn gọn (1–2 câu/ý)**.

---

## 3. Quy Tắc Chất Lượng
- **Không học thuật sáo rỗng:** Tập trung vào *vấn đề thật — cách giải quyết thật — lý do kỹ thuật*.
- **Ngôn ngữ:** Tiếng Việt tự nhiên, giữ nguyên các thuật ngữ chuyên ngành tiếng Anh chuẩn (ví dụ: *Cache-Aside, Cache Eviction, Compound Index, Event-Driven, Tree-shaking, Module Scope*).
- **Chủ động tương tác:** Cuối mỗi lượt trả lời, hỏi xem người dùng muốn **đóng vai phỏng vấn thử (mock interview)** cho câu đó hay chuyển sang **task/chủ đề tiếp theo** trong WDP301.
