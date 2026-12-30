"""Pydantic request/response schemas cho router đơn thuốc và tư vấn AI."""

from pydantic import BaseModel


class SymptomRequest(BaseModel):
    """Dữ liệu đầu vào cho endpoint tư vấn theo mô tả triệu chứng."""

    symptoms: str
    branch_id: str | None = None


class ChatMessage(BaseModel):
    """Một tin nhắn trong lịch sử hội thoại tư vấn AI."""

    role: str
    content: str


class ChatRequest(BaseModel):
    """Dữ liệu đầu vào cho endpoint chatbot tư vấn sức khỏe đa lượt."""

    user_id: str | None = None
    message: str = ""
    history: list[ChatMessage] = []
    age_group: str | None = None
    gender: str | None = None
    allergies: list[str] = []
    allergic_medicines: list[str] = []
    allergic_ingredients: list[str] = []
    chronic_conditions: list[str] = []
    blood_type: str | None = None
    medical_notes: str | None = None
    image_base64: str | None = None
    session_id: str | None = None
    image_url: str | None = None


class SaveSessionRequest(BaseModel):
    """Dữ liệu lưu hoặc đồng bộ một phiên trò chuyện vào MongoDB."""

    user_id: str
    session_id: str
    title: str
    messages: list[dict] = []
    created_at: int | None = None
    updated_at: int | None = None
    replace_messages: bool = False


class RenameSessionRequest(BaseModel):
    """Dữ liệu đổi tên một phiên trò chuyện đã lưu."""

    user_id: str
    title: str


class InteractionRequest(BaseModel):
    """Danh sách tên thuốc cần kiểm tra tương tác dược lý."""

    medicines: list[str]


class VerifyCountRequest(BaseModel):
    """Dữ liệu dược sĩ/nhân viên kho xác nhận số lượng kiểm đếm thực tế."""

    actualQty: int
    verifiedBy: str


class SeasonalAnalysisRequest(BaseModel):
    """Dữ liệu đầu vào cho endpoint phân tích xu hướng mùa vụ bằng AI."""

    dataset: list
    weatherRegion: str
    currentSeason: str
    currentMonth: str


class ExportMarkdownRequest(BaseModel):
    """Dữ liệu xuất báo cáo Markdown từ kết quả quét đơn thuốc."""

    ocr_result: dict
    match_result: dict
    inventory_status: dict | None = None


class ScanSampleRequest(BaseModel):
    """Tên tập tin ảnh đơn thuốc mẫu cần quét kiểm thử."""

    filename: str = "image.png"
