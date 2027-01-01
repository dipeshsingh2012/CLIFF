import pytest
import sys
import os

# Defensive: Ensure the backend directory is in sys.path even if 
# the user runs pytest from the project root instead of the backend folder.
backend_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

@pytest.fixture(scope="session")
def env_config():
    """Provides a consistent environment configuration for all tests."""
    return {
        "TESTING": True,
        "DATABASE_URL": "postgresql://user:pass@localhost:5432/test_db",
        "TENANT_ID": "test-tenant-123"
    }
