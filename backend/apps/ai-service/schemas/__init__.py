"""Các Pydantic schema dùng chung cho AI Service."""

from schemas.prescription import (
    SymptomRequest,
    ChatMessage,
    ChatRequest,
    SaveSessionRequest,
    RenameSessionRequest,
    InteractionRequest,
    VerifyCountRequest,
    SeasonalAnalysisRequest,
    ExportMarkdownRequest,
    ScanSampleRequest,
)

__all__ = [
    "SymptomRequest",
    "ChatMessage",
    "ChatRequest",
    "SaveSessionRequest",
    "RenameSessionRequest",
    "InteractionRequest",
    "VerifyCountRequest",
    "SeasonalAnalysisRequest",
    "ExportMarkdownRequest",
    "ScanSampleRequest",
]
