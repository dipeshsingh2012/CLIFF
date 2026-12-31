Implementation Plan: Keywords Page & Studio Header UX Improvements
1. Goals & Scope

Pure frontend refactor across 4 components (zero backend/DB changes needed):

Combine the 3 stacked top header rows into 1 unified row on the Keywords page (eliminating the separate StudioView target-job bar + KeywordInsertionPanel version/ATS bar + GapOpportunitiesCard title bar overhead).
Remove the company/job selector <select> dropdown in StudioView.jsx and replace it with a clean static target-job display (Title @ Company + live score/version pill).
Make the company name a clickable link pointing to selectedJob.company_url (falling back to selectedJob.company_reviews?.website_url, validated http(s)-only, opening in a new tab).
Add a per-card "Discuss with AI" link/button on every Truthful Insertion Opportunity card in GapOpportunitiesCard.jsx that opens Co-Pilot, scrolls to and focuses the Co-Pilot text box, and pre-fills a discussion starter (autoSend: false) for that specific opportunity so you can think through your real story with AI before asking it to draft the resume update.
2. Proposed Changes
2.1 Unified Single-Row Studio Header (StudioView.jsx + KeywordInsertionPanel.jsx)
StudioView.jsx
Replace the <select> dropdown (lines 118-134) with a compact single-line target-job badge:
Job title + @ + clickable company link (company_url || company_reviews?.website_url with ExternalLink icon when valid http(s), plain bold text otherwise).
Live status slot (passed up from KeywordInsertionPanel via a lightweight callback onKeywordsMetaChange, or rendered inline): v{version}, Live ATS: {score}%, saving/status pill, and Unsaved Co-Pilot Draft alert pill when active.
Keep the 4 Studio sub-tabs (Keyword Insertion, Tailored Resume, Cover Letter & Outreach, CLIFF Academy) right-aligned on the same single row (wrapping cleanly on narrow screens).
KeywordInsertionPanel.jsx
Remove the redundant standalone top header card (lines 186-254), lifting version, liveAtsScore, isSaving, statusMessage, and hasUnsavedCopilotDraft into the unified StudioView header row (keeping the unsaved-draft navigation guard when switching to Tailored Resume).
Pass headerRightAction (e.g. Re-scan + View & Edit Tailored Resume →) cleanly into the GapOpportunitiesCard section header or unified top row so there is only 1 top header bar above the opportunity cards.
2.2 Per-Card "Discuss with AI" Link (GapOpportunitiesCard.jsx + KeywordInsertionPanel.jsx + MasterAiCoachPanel.jsx)
GapOpportunitiesCard.jsx
Accept a new onDiscussOpportunity(opp) prop.
On each Truthful Insertion Opportunity card (stopping <label> checkbox click propagation via e.preventDefault(); e.stopPropagation()), add a crisp Discuss with AI button/link (with MessageSquare / Sparkles icon):
Clicking it calls onDiscussOpportunity(opp).
Trim the card's outer header padding/subtitle so the opportunities grid sits immediately below the unified 1-row header.
KeywordInsertionPanel.jsx
Add buildOpportunityDiscussionPrompt(opp) that crafts a concise, conversational starter (including the skill name, target role/section, existing bullet quote, proposed angle, and clarifying question) inviting discussion before drafting—not auto-sending.
Add handleDiscussOpportunity(opp):
If resume?.id exists: sets copilotPrompt = { target: "general", text: buildOpportunityDiscussionPrompt(opp), autoSend: false, focusInput: true }.
If resume?.id does not exist yet: generates the baseline tailored resume first, then opens Co-Pilot with autoSend: false, focusInput: true.
MasterAiCoachPanel.jsx
Add inputRef on the Co-Pilot <textarea>.
When externalPrompt arrives with autoSend: false (and focusInput: true):
Expand Co-Pilot (setIsOpen(true)), pre-fill input, scroll directly to the input box (inputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })), focus the textarea, and place the cursor at the end so you can immediately type and discuss with AI.
3. Edge Cases & Craftsmanship Checks
Checkbox click isolation: Clicking Discuss with AI inside an opportunity card's <label> must NOT toggle that card's checkbox (stopPropagation + preventDefault).
URL safety: Only render the company name as <a href> when company_url / company_reviews.website_url matches /^https?:\/\//i, always with target="_blank" rel="noopener noreferrer".
Unsaved draft protection: Preserve the warning/confirmation when switching from Keyword Insertion to Tailored Resume while a Co-Pilot draft is unsaved.
Zero backend/schema churn: No API or DB changes required.
4. Verification Plan
cd /home/dipes/projects/CLIFF/frontend && npm run lint (0 errors)
Manual UI check on /studio/.../keywords:
Confirm the top header is a single compact row with no <select> dropdown.
Confirm clicking the company name opens the company link in a new tab.
Confirm clicking Discuss with AI on any Truthful Insertion card does not toggle its checkbox, scrolls to Co-Pilot, pre-fills the text box without auto-sending, and focuses the cursor for discussion.