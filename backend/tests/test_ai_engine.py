import pytest
from app.services.ai_engine import AIEngine  # Corrected import path
from app.core.config import settings

@pytest.mark.asyncio
async def test_ai_engine_initialization(env_config):
    """
    Example of a corrected test using the new structure.
    - Uses 'from app...' instead of 'from backend.app...'
    - Uses the 'env_config' fixture from conftest.py
    """
    engine = AIEngine(tenant_id=env_config["tenant_id"])
    assert engine.is_active is True
    assert engine.tenant_id == "test-tenant-123"

@pytest.mark.asyncio
async def test_ai_engine_error_handling():
    """Test edge cases for the AI engine."""
    engine = AIEngine(tenant_id="empty")
    with pytest.raises(ValueError):
        await engine.process_prompt("")
