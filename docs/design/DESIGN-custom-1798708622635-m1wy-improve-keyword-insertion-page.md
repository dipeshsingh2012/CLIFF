```markdown
# Technical Design: Improve Keyword Insertion Page Cards with JD vs. Resume Comparison & AI Phrase Recommendation

## 1. Overview & Context
- **Issue**: #custom-1798708622635-m1wy
- **Core Problem**: The current Keyword Insertion page provides keywords but lacks the "Why" and "How." Users see a list of keywords without knowing the specific context from the Job Description (JD) that triggered the suggestion, what their current resume says (or if it's missing), and how to naturally integrate the keyword into their existing experience. This creates cognitive load and friction during the tailoring process.
- **Proposed Solution**: Transform the keyword cards from simple labels into structured "Insight Cards." This involves updating the backend AI orchestration to extract and return three specific contextual fields per keyword: `jd_context`, `resume_context`, and `ai_recommendation`. The frontend will then render these in a visually distinct, three-section layout designed for rapid scanning and one-click action.

## 2. Architecture & Component Interaction
```mermaid
graph TD
    Client["Frontend: KeywordInsertionPanel.jsx"] --> API["Backend: FastAPI Endpoint"]
    API --> AI["Backend: ai_engine.py"]
    AI --> LLM["LLM (Gemini/OpenAI)"]
    LLM -- "Structured JSON (jd_context, resume_context, ai_recommendation)" --> AI
    AI --> API
    API --> Client
    Client -- "1-Click Copy/Insert" --> Client
```

## 3. File Impact Matrix
| Action | File Path | Description |
| :--- | :--- | :--- |
| `[MODIFY]` | `backend/models.py` | Update Pydantic schemas to include the new contextual fields for keyword analysis. |
| `[MODIFY]` | `backend/ai_engine.py` | Update the LLM system prompt to enforce the extraction of `jd_context`, `resume_context`, and `ai_recommendation`. |
| `[MODIFY]` | `frontend/src/components/KeywordInsertionPanel.jsx` | Redesign the card UI to render the three new sections using Tailwind CSS. |
| `[MODIFY]` | `frontend/src/api.js` | (If necessary) Ensure the API client correctly maps the updated response structure. |

## 4. Data Models & API Contracts
### Pydantic Model (Backend)
The keyword analysis response will be updated to include a more robust `KeywordInsight` object.

```python
class KeywordInsight(BaseModel):
    keyword: str
    match_score: float  # 0.0 to 1.0
    jd_context: str     # The specific snippet or requirement from the JD
    resume_context: str # The matching snippet from the resume OR "Not found in resume"
    ai_recommendation: str # A ready-to-use bullet point or phrase
    category: str       # e.g., "Hard Skill", "Soft Skill", "Tool"
```

### API Response Structure
```json
{
  "analysis_id": "uuid",
  "keywords": [
    {
      "keyword": "Python (FastAPI)",
      "match_score": 0.3,
      "jd_context": "Must have experience building scalable APIs using FastAPI and Python.",
      "resume_context": "Not found in resume",
      "ai_recommendation": "Developed high-performance RESTful APIs using Python and FastAPI, optimizing endpoint latency by 20%.",
      "category": "Technical Skill"
    }
  ]
}
```

## 5. Security, Invariants & Multi-Tenancy
- **Tenant Isolation**: All keyword analysis requests must be tied to a `tenant_id` (user session) to ensure one user's resume data is never used to generate context for another user's JD analysis.
- **Prompt Injection Defense**: The updated prompt in `ai_engine.py` will use strict delimiters and instruction sets to prevent the LLM from being manipulated by malicious content within the uploaded JD or Resume.
- **Input Sanitization**: All text returned from the LLM (`jd_context`, etc.) will be treated as untrusted content and sanitized before rendering in the React frontend to prevent XSS.

## 6. Verification & Test Strategy
- **Backend Unit Tests**:
    - `backend/tests/test_ai_engine.py`: Mock LLM responses to verify that the parser correctly handles the new `KeywordInsight` schema, including edge cases like empty strings or extremely long context snippets.
    - Validate that `match_score` remains within the `0.0-1.0` range.
- **Frontend Component Tests**:
    - Verify that `KeywordInsertionPanel.jsx` correctly renders the "What JD Says," "What Your Resume Says," and "AI Recommendation" sections.
    - Ensure the "Copy" button correctly copies the `ai_recommendation` string to the clipboard.
    - Test visual responsiveness: Ensure the 3-section layout stacks appropriately on mobile devices.
- **Integration Test**:
    - End-to-end flow: Upload Resume -> Upload JD -> Verify Keyword Cards display the new structured data.
```