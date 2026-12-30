import sys
if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

import os
from dotenv import load_dotenv

# Nạp biến môi trường từ backend/.env trước khi import routers/services
_backend_env = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".env"))
if os.path.exists(_backend_env):
    load_dotenv(_backend_env)
else:
    load_dotenv()

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from routers import prescription, forecast, token_usage, translation
from services.token_usage_service import ensure_token_usage_indexes, set_request_actor
from resources.scripts.index_from_mongo import main as index_db
from qdrant_client import QdrantClient

app = FastAPI(
    title="AI Prescription & Demand Forecast Service",
    description="Microservice for handling symptom checking, AI prescription, and GPU-accelerated Demand Forecasting",
    version="1.0.0"
)

import threading

# Initialize Qdrant collection on startup
@app.on_event("startup")
def init_qdrant_async():
    def qdrant_thread():
        try:
            from services.rag_service import get_qdrant_client
            import time
            # wait a bit for server to fully start
            time.sleep(5)
            
            qdrant = get_qdrant_client()
            # Check if collection exists before re-indexing
            if qdrant:
                if not qdrant.collection_exists("medical_knowledge"):
                    print("Collection 'medical_knowledge' not found! Indexing from DB...", flush=True)
                    index_db()
                else:
                    print("Collection 'medical_knowledge' already exists.", flush=True)
        except Exception as e:
            print(f"Error checking Qdrant collection on startup: {e}", flush=True)

    thread = threading.Thread(target=qdrant_thread)
    thread.daemon = True
    thread.start()

# Tự động kiểm tra và huấn luyện mô hình AI Forecast trên GPU nếu chưa có model
@app.on_event("startup")
def init_forecast_model_async():
    def forecast_thread():
        try:
            import time
            time.sleep(3)
            models_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "resources", "models"))
            pt_file = os.path.join(models_dir, "pharma_forecast_model.pt")
            pth_file = os.path.join(models_dir, "pharma_forecast_model.pth")
            
            if not os.path.exists(pt_file) and not os.path.exists(pth_file):
                print("[Auto-Train] Chưa tìm thấy checkpoint mô hình AI Forecast. Đang tự động huấn luyện ngầm trên GPU...", flush=True)
                from resources.scripts.train_forecast_gpu import train_pharma_forecast_model
                train_pharma_forecast_model(epochs=60, batch_size=64)
                print("[Auto-Train] Đã hoàn tất huấn luyện mô hình AI Forecast khi khởi động!", flush=True)
            else:
                print("[Auto-Train] Mô hình AI Forecast đã sẵn sàng (pharma_forecast_model.pt/pth tồn tại).", flush=True)
        except Exception as e:
            print(f"[Auto-Train] Cảnh báo lỗi khởi động train mô hình: {e}", flush=True)

    thread = threading.Thread(target=forecast_thread)
    thread.daemon = True
    thread.start()

# Khởi tạo index MongoDB cho chat_sessions và chat_messages khi startup (không chạy trong HTTP request)
@app.on_event("startup")
def init_chat_indexes_async():
    def chat_indexes_thread():
        try:
            prescription.ensure_chat_indexes()
        except Exception as e:
            print(f"[AI Service] Lỗi khởi tạo index chat khi startup: {e}", flush=True)

    thread = threading.Thread(target=chat_indexes_thread)
    thread.daemon = True
    thread.start()

frontend_url = os.getenv("FRONTEND_URL", "http://localhost:3000")
allowed_origins = [
    o.strip() for o in os.getenv("CORS_ALLOWED_ORIGINS", frontend_url).split(",") if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1):.*",
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Internal-Token", "X-User-Id", "X-User-Role", "X-Branch-Id"],
)


from fastapi.staticfiles import StaticFiles

from urllib.parse import unquote


@app.middleware("http")
async def attach_ai_actor_context(request: Request, call_next):
    """Gắn thông tin người dùng từ API Gateway vào ContextVar để ghi log tiêu thụ token."""
    raw_name = request.headers.get("x-user-name") or ""
    set_request_actor(
        user_id=request.headers.get("x-user-id"),
        user_name=unquote(raw_name) if raw_name else None,
        user_role=request.headers.get("x-user-role"),
        branch_id=request.headers.get("x-branch-id"),
        endpoint=request.url.path,
    )
    return await call_next(request)


@app.on_event("startup")
def init_token_usage_indexes_on_startup():
    """Khởi tạo index cho collection log token lúc startup."""
    ensure_token_usage_indexes()


app.include_router(prescription.router)
app.include_router(forecast.router)
app.include_router(token_usage.router)
app.include_router(translation.router)

# Đã gỡ public mount /static không xác thực; file upload phục vụ qua router có kiểm tra X-Internal-Token (/static/uploads/{filename})
static_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "resources", "static"))
os.makedirs(static_dir, exist_ok=True)

@app.get("/")
def read_root():
    return {"status": "ok", "service": "ai-service"}

@app.get("/health")
def health_check():
    return {"status": "ok", "service": "ai-service"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
