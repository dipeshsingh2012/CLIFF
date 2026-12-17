"""CLIFF Web Scraper, Parser & In-App Browser Proxy Engine.

Provides automated URL fetching, headless-style DOM parsing,
clean Markdown content extraction, and framing-proxy rewriting
for integrated in-app browser viewing.
"""

import re
import time
import logging
from typing import Dict, Any, Optional
from urllib.parse import urlparse, urljoin

import httpx
import lxml.html

logger = logging.getLogger("cliff.scraper")
logger.setLevel(logging.INFO)

# Standard realistic browser headers to avoid trivial bot blocks
BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate",
    "DNT": "1",
    "Connection": "keep-alive",
    "Upgrade-Insecure-Requests": "1",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
}


def _extract_company_from_url_or_title(url: str, title: str, og_site_name: Optional[str] = None) -> str:
    """Heuristic extraction of company name from URL domain or title."""
    if og_site_name and og_site_name.lower() not in ["linkedin", "greenhouse", "lever", "workday", "ashby", "rippling"]:
        logger.debug(f"[Scraper Extractor] Company resolved from og:site_name: '{og_site_name.strip()}'")
        return og_site_name.strip()

    parsed = urlparse(url)
    domain_parts = parsed.netloc.split(".")

    # Known ATS domain subdomains: e.g. figma.greenhouse.io or jobs.lever.co/figma
    if "greenhouse.io" in parsed.netloc:
        path_parts = [p for p in parsed.path.split("/") if p]
        if path_parts:
            company = path_parts[0].replace("-", " ").capitalize()
            logger.debug(f"[Scraper Extractor] Greenhouse path company extraction: '{company}'")
            return company
    elif "lever.co" in parsed.netloc:
        path_parts = [p for p in parsed.path.split("/") if p]
        if path_parts:
            company = path_parts[0].replace("-", " ").capitalize()
            logger.debug(f"[Scraper Extractor] Lever path company extraction: '{company}'")
            return company
    elif "ashbyhq.com" in parsed.netloc:
        path_parts = [p for p in parsed.path.split("/") if p]
        if path_parts:
            company = path_parts[0].replace("-", " ").capitalize()
            logger.debug(f"[Scraper Extractor] Ashby path company extraction: '{company}'")
            return company
    elif parsed.netloc.lower() == "ats.rippling.com":
        path_parts = [p for p in parsed.path.split("/") if p]
        if path_parts:
            company = path_parts[0].replace("-", " ").replace("_", " ").strip().title()
            logger.debug("[Scraper Extractor] Rippling path company extraction: '%s'", company)
            return company

    # Parse title heuristics: "Job Title at Company", "Company - Job Title", "Job Title | Company"
    delimiters = [" at ", " @ ", " - ", " | ", " – ", " — "]
    for delim in delimiters:
        if delim in title:
            parts = title.split(delim)
            if delim in [" at ", " @ "]:
                company = parts[-1].strip().split(" - ")[0].split(" | ")[0].strip()
                logger.debug(f"[Scraper Extractor] Title delimiter '{delim}' company extraction: '{company}'")
                return company
            else:
                # E.g. "Google - Software Engineer" vs "Software Engineer - Google"
                # If first part looks like a known company or shorter, return appropriate part
                if len(parts[0].strip().split()) <= 2 and len(parts[1].strip().split()) > 2:
                    company = parts[0].strip()
                else:
                    company = parts[-1].strip()
                logger.debug(f"[Scraper Extractor] Title delimiter '{delim}' company extraction: '{company}'")
                return company

    # Fallback to main domain name
    if len(domain_parts) >= 2:
        candidate = domain_parts[-2]
        if candidate not in ["linkedin", "indeed", "glassdoor", "monster", "ziprecruiter"]:
            company = candidate.capitalize()
            logger.debug(f"[Scraper Extractor] Domain fallback company extraction: '{company}'")
            return company

    logger.debug("[Scraper Extractor] Falling back to generic 'Company'")
    return "Company"


def _clean_job_title(title: str, company: str) -> str:
    """Removes platform noise from title string."""
    original_title = title
    title = re.sub(r"\s*\|\s*LinkedIn.*$", "", title, flags=re.IGNORECASE)
    title = re.sub(r"\s*-\s*LinkedIn.*$", "", title, flags=re.IGNORECASE)
    title = re.sub(r"\s*\|\s*Greenhouse.*$", "", title, flags=re.IGNORECASE)
    title = re.sub(r"\s*\|\s*Lever.*$", "", title, flags=re.IGNORECASE)
    title = re.sub(r"\s*\|\s*Workday.*$", "", title, flags=re.IGNORECASE)
    title = re.sub(r"Careers at.*$", "", title, flags=re.IGNORECASE)
    title = re.sub(r"Job Application for\s*", "", title, flags=re.IGNORECASE)

    if company and f" at {company}" in title:
        title = title.split(f" at {company}")[0].strip()
    if company and f" @ {company}" in title:
        title = title.split(f" @ {company}")[0].strip()
    if company and f"{company} - " in title:
        title = title.replace(f"{company} - ", "").strip()

    cleaned = title.strip() or "Position"
    if cleaned != original_title:
        logger.debug(f"[Scraper Cleaner] Cleaned job title: '{original_title}' -> '{cleaned}'")
    return cleaned


def html_to_markdown(root_el) -> str:
    """Converts a parsed lxml HTML element tree into clean Markdown."""
    output = []

    def walk(el):
        tag = el.tag.lower() if isinstance(el.tag, str) else ""
        if tag in ["script", "style", "noscript", "svg", "iframe", "canvas", "head", "button", "input"]:
            return

        if tag in ["h1", "h2", "h3", "h4", "h5", "h6"]:
            level = int(tag[1])
            text = (el.text or "").strip()
            if text:
                output.append(f"\n\n{'#' * level} {text}\n")
        elif tag == "p":
            output.append("\n\n")
            if el.text:
                output.append(el.text)
        elif tag == "li":
            output.append("\n- ")
            if el.text:
                output.append(el.text.strip())
        elif tag in ["br", "hr"]:
            output.append("\n")
        elif tag == "strong" or tag == "b":
            if el.text:
                output.append(f" **{el.text.strip()}** ")
        else:
            if el.text:
                output.append(el.text)

        for child in el:
            walk(child)
            if child.tail:
                output.append(child.tail)

        if tag in ["p", "div", "section", "article", "tr", "table"]:
            output.append(" ")

    walk(root_el)
    raw = "".join(output)
    cleaned = re.sub(r"[ \t]+", " ", raw)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


async def fetch_and_parse_url(url: str) -> Dict[str, Any]:
    """Fetches a URL and parses it into structured job attributes and clean Markdown."""
    start_time = time.perf_counter()
    parsed = urlparse(url)
    if not parsed.scheme or parsed.scheme not in ["http", "https"]:
        logger.warning(f"[Scraper] Rejected invalid URL scheme: '{url}'")
        raise ValueError("Invalid URL scheme. Must start with http:// or https://")

    # If it is a LinkedIn URL, build candidates starting with the guest API to avoid 429 rate limits
    urls_to_try = [url]
    if "linkedin.com" in parsed.netloc.lower():
        job_id_match = (
            re.search(r"/jobs/view/(\d+)", url)
            or re.search(r"currentJobId=(\d+)", url)
            or re.search(r"/jobPosting/(\d+)", url)
        )
        if job_id_match:
            job_id = job_id_match.group(1)
            urls_to_try = [
                f"https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{job_id}",
                f"https://www.linkedin.com/jobs/view/{job_id}/",
                url
            ]

    html_text = None
    last_error = None

    async with httpx.AsyncClient(
        headers=BROWSER_HEADERS,
        follow_redirects=True,
        timeout=15.0
    ) as client:
        for target_candidate in urls_to_try:
            logger.info(f"[Scraper] Dispatching GET request to: {target_candidate}")
            try:
                resp = await client.get(target_candidate)
                final_url = str(resp.url).lower()
                logger.info(f"[Scraper] Received HTTP {resp.status_code} from {resp.url} (bytes={len(resp.content)})")
                if "linkedin.com/authwall" in final_url or "checkpoint" in final_url or "login" in final_url:
                    logger.warning(f"[Scraper] Authwall/Login wall detected at candidate: {final_url}")
                    continue

                if resp.status_code == 200 and len(resp.content) > 500:
                    html_text = resp.text
                    break
                elif resp.status_code in [401, 403, 429]:
                    last_error = f"Platform blocked automated access (HTTP {resp.status_code})."
                    continue
                resp.raise_for_status()
            except httpx.HTTPStatusError as e:
                logger.error(f"[Scraper] HTTP error {e.response.status_code} reaching {target_candidate}: {e}")
                last_error = f"Platform blocked automated access (HTTP {e.response.status_code})."
            except Exception as e:
                logger.error(f"[Scraper] Network or parsing exception for {target_candidate}: {e}")
                last_error = str(e)

    if not html_text:
        err_msg = last_error or "Unable to retrieve job posting."
        raise RuntimeError(
            f"{err_msg} Open this job in your browser and use the CLIFF Chrome Extension badge to ingest with your active session."
        )

    doc = lxml.html.fromstring(html_text)

    # Remove script, style, noscript, svg, iframe
    bad_tags = doc.xpath("//script | //style | //noscript | //svg | //iframe | //canvas | //meta | //link")
    removed_count = 0
    for bad in bad_tags:
        try:
            bad.getparent().remove(bad)
            removed_count += 1
        except Exception:
            pass
    logger.debug(f"[Scraper Sanitizer] Removed {removed_count} script/style/frame elements from DOM.")

    # Extract metadata tags before stripping head
    raw_doc = lxml.html.fromstring(html_text)
    title_nodes = (
        raw_doc.xpath("//h2[contains(@class, 'topcard__title')]/text()")
        or raw_doc.xpath("//h1[contains(@class, 'topcard__title')]/text()")
        or raw_doc.xpath("//h1/text()")
        or raw_doc.xpath("//title/text()")
    )
    raw_title = title_nodes[0].strip() if title_nodes else ""

    og_title_nodes = raw_doc.xpath("//meta[@property='og:title']/@content")
    og_title = og_title_nodes[0].strip() if og_title_nodes else ""

    og_site_nodes = raw_doc.xpath("//meta[@property='og:site_name']/@content")
    og_site_name = og_site_nodes[0].strip() if og_site_nodes else ""

    og_desc_nodes = raw_doc.xpath("//meta[@property='og:description']/@content")
    og_desc = og_desc_nodes[0].strip() if og_desc_nodes else ""

    effective_title = og_title or raw_title
    company = _extract_company_from_url_or_title(url, effective_title, og_site_name)

    # If company extracted is generic or failed, check topcard organization link
    if not company or company.lower() in ["linkedin", "position", "company"]:
        comp_nodes = raw_doc.xpath("//a[contains(@class, 'topcard__org-name-link')]/text()") or raw_doc.xpath("//span[contains(@class, 'topcard__flavor')]/text()")
        if comp_nodes and comp_nodes[0].strip():
            company = comp_nodes[0].strip()

    job_title = _clean_job_title(effective_title, company)
    logger.info(f"[Scraper Metadata] Extracted: raw_title='{raw_title}', og_title='{og_title}', company='{company}', cleaned_title='{job_title}'")

    # Specific ATS selector targeting
    target_node = None
    selectors = [
        # LinkedIn
        "//div[contains(@class, 'show-more-less-html__markup')]",
        "//div[contains(@class, 'jobs-description__content')]",
        "//div[contains(@class, 'description__text')]",
        # Greenhouse
        "//div[@id='content']",
        "//div[@id='app_body']",
        "//div[contains(@class, 'app-body')]",
        # Lever
        "//div[contains(@class, 'section-wrapper')]",
        "//div[contains(@class, 'posting-page')]",
        # Ashby
        "//div[contains(@class, 'JobPosting_description')]",
        "//div[contains(@class, '_jobDescription_')]",
        # Workday
        "//div[@data-automation-id='jobPostingDescription']",
        # Generic semantic containers
        "//article",
        "//main",
        "//div[@role='main']",
    ]

    matched_selector = None
    for sel in selectors:
        nodes = doc.xpath(sel)
        if nodes and len((nodes[0].text_content() or "").strip()) > 150:
            target_node = nodes[0]
            matched_selector = sel
            break

    if target_node is not None:
        logger.info(f"[Scraper Selectors] Targeted container matched selector: '{matched_selector}'")
    else:
        logger.info("[Scraper Selectors] No specialized selector matched; falling back to <body>.")
        target_node = doc.body if doc.body is not None else doc

    markdown_body = html_to_markdown(target_node)
    if len(markdown_body) < 100 and og_desc:
        logger.info(f"[Scraper Markdown] Short container text ({len(markdown_body)} chars); prepending og:description ({len(og_desc)} chars).")
        markdown_body = f"{og_desc}\n\n{markdown_body}"

    # Extract location hints if present in text or topcard
    loc_nodes = raw_doc.xpath("//span[contains(@class, 'topcard__flavor--bullet')]/text()")
    if loc_nodes and loc_nodes[0].strip():
        location = loc_nodes[0].strip()
    else:
        location = "Remote"
        loc_match = re.search(r"(?:Location|Based in|Office):\s*([^\n\r]+)", markdown_body, re.IGNORECASE)
        if loc_match:
            location = loc_match.group(1).strip()
        elif "hybrid" in markdown_body.lower():
            location = "Hybrid"
        elif "remote" in markdown_body.lower():
            location = "Remote"

    duration_ms = (time.perf_counter() - start_time) * 1000.0
    logger.info(f"[Scraper] Successfully parsed {url} in {duration_ms:.1f}ms: title='{job_title}', company='{company}', location='{location}', markdown_len={len(markdown_body)}")

    return {
        "url": url,
        "title": job_title,
        "company": company,
        "location": location,
        "markdown_description": markdown_body,
        "raw_title": raw_title,
        "source": "URL Scraper"
    }


def rewrite_html_for_proxy(html_text: str, target_url: str) -> str:
    """Prepares live target HTML for safe embedding inside CLIFF In-App Browser iframe.
    
    1. Injects `<base href="..." target="_blank">` to ensure relative CSS/JS/images load.
    2. Injects script to neutralize frame-busting JavaScript.
    3. Injects a discrete CLIFF In-App Browser banner at the top with quick actions.
    """
    logger.info(f"[Proxy Rewrite] Rewriting HTML for {target_url} (input_len={len(html_text)} bytes)")
    try:
        doc = lxml.html.fromstring(html_text)
    except Exception as e:
        logger.warning(f"[Proxy Rewrite] Failed to parse HTML with lxml ({e}); returning original text.")
        return html_text

    # 1. Invalidate CSP meta tags
    csp_tags = doc.xpath("//meta[translate(@http-equiv, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')='content-security-policy']")
    for meta in csp_tags:
        meta.getparent().remove(meta)
    logger.debug(f"[Proxy Rewrite] Removed {len(csp_tags)} CSP meta tags.")

    # 2. Add or update <base> tag
    head = doc.xpath("//head")
    base_tag = f'<base href="{target_url}" target="_blank">'
    anti_framebust_script = """
    <script>
      try {
        window.top = window.self;
        window.parent = window.self;
      } catch(e) {}
    </script>
    """

    banner_html = f"""
    <div id="cliff-browser-bar" style="
      position: sticky;
      top: 0;
      left: 0;
      right: 0;
      z-index: 999999;
      background: #1c1917;
      color: #fafaf9;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 12px;
      padding: 8px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid #44403c;
      box-shadow: 0 2px 8px rgba(0,0,0,0.3);
    ">
      <div style="display: flex; align-items: center; gap: 8px;">
        <span style="font-weight: 700; color: #fbbf24;">⚡ CLIFF Integrated Browser</span>
        <span style="color: #a8a29e; font-size: 11px; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
          {target_url}
        </span>
      </div>
      <div style="display: flex; align-items: center; gap: 8px;">
        <a href="{target_url}" target="_blank" rel="noreferrer" style="
          color: #f5f5f4;
          text-decoration: none;
          background: #292524;
          padding: 4px 8px;
          border-radius: 4px;
          border: 1px solid #57534e;
          font-size: 11px;
        ">Open Original ↗</a>
      </div>
    </div>
    """

    output_str = lxml.html.tostring(doc, encoding="unicode")
    
    # Inject base & anti-framebust inside <head>
    if "<head>" in output_str:
        output_str = output_str.replace("<head>", f"<head>{base_tag}{anti_framebust_script}", 1)
    elif "<HEAD>" in output_str:
        output_str = output_str.replace("<HEAD>", f"<HEAD>{base_tag}{anti_framebust_script}", 1)
    else:
        output_str = f"{base_tag}{anti_framebust_script}{output_str}"

    # Inject banner right after <body>
    if "<body>" in output_str:
        output_str = output_str.replace("<body>", f"<body>{banner_html}", 1)
    elif "<body " in output_str:
        idx = output_str.find("<body ")
        end_idx = output_str.find(">", idx)
        if end_idx != -1:
            output_str = output_str[:end_idx+1] + banner_html + output_str[end_idx+1:]
    else:
        output_str = banner_html + output_str

    logger.info(f"[Proxy Rewrite] Completed rewrite for {target_url} (output_len={len(output_str)} bytes)")
    return output_str


def generate_reader_mode_html(title: str, company: str, location: str, markdown_body: str, source_url: str) -> str:
    """Generates an elegant, distraction-free Reader View HTML for job postings."""
    logger.info(f"[Reader Mode] Rendering reader view for '{title}' @ '{company}' (body_len={len(markdown_body)} chars)")
    # Convert simple markdown headers & lists to basic HTML for reader view
    body_html = markdown_body
    body_html = re.sub(r"### (.*?)\n", r"<h3 style='color:#1c1917; font-size:16px; margin:20px 0 8px 0; font-weight:700;'>\1</h3>", body_html)
    body_html = re.sub(r"## (.*?)\n", r"<h2 style='color:#1c1917; font-size:18px; margin:24px 0 10px 0; font-weight:700;'>\1</h2>", body_html)
    body_html = re.sub(r"# (.*?)\n", r"<h1 style='color:#1c1917; font-size:22px; margin:28px 0 12px 0; font-weight:800;'>\1</h1>", body_html)
    body_html = re.sub(r"\n- (.*?)(?=\n|$)", r"<li style='margin-bottom:6px;'>\1</li>", body_html)
    body_html = re.sub(r"(<li.*?>.*?</li>)+", r"<ul style='padding-left:20px; margin:12px 0; line-height:1.6;'>\g<0></ul>", body_html, flags=re.DOTALL)
    body_html = re.sub(r"\n{2,}", r"</p><p style='margin:12px 0; line-height:1.65;'>", body_html)

    rendered = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>{title} - CLIFF Reader</title>
  <style>
    body {{
      background-color: #FAF8F5;
      color: #292524;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 0;
    }}
    .nav-bar {{
      position: sticky;
      top: 0;
      background: #ffffff;
      border-bottom: 1px solid #e7e5e4;
      padding: 10px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      box-shadow: 0 1px 3px rgba(0,0,0,0.05);
    }}
    .container {{
      max-width: 760px;
      margin: 32px auto;
      padding: 32px;
      background: #ffffff;
      border-radius: 12px;
      border: 1px solid #e7e5e4;
      box-shadow: 0 4px 12px rgba(0,0,0,0.04);
    }}
    .badge {{
      display: inline-block;
      padding: 3px 8px;
      border-radius: 9999px;
      font-size: 11px;
      font-weight: 600;
      background: #f5f5f4;
      color: #57534e;
      border: 1px solid #d6d3d1;
      margin-right: 6px;
    }}
  </style>
</head>
<body>
  <div class="nav-bar">
    <div style="display: flex; align-items: center; gap: 8px;">
      <span style="font-weight: 700; color: #b45309; font-size: 13px;">⚡ CLIFF Clean Reader</span>
      <span style="font-size: 11px; color: #78716c;">Distraction-Free Mode</span>
    </div>
    <a href="{source_url}" target="_blank" rel="noreferrer" style="font-size: 12px; color: #b45309; text-decoration: none; font-weight: 600;">Open Original Page ↗</a>
  </div>
  <div class="container">
    <div>
      <span class="badge">{company}</span>
      <span class="badge">{location}</span>
    </div>
    <h1 style="color: #1c1917; font-size: 26px; font-weight: 800; margin: 12px 0 6px 0;">{title}</h1>
    <div style="font-size: 13px; color: #78716c; margin-bottom: 24px; border-bottom: 1px solid #f5f5f4; padding-bottom: 16px;">
      Source: <a href="{source_url}" target="_blank" style="color: #78716c;">{source_url}</a>
    </div>
    <div style="font-size: 15px; color: #292524;">
      <p style='margin:12px 0; line-height:1.65;'>{body_html}</p>
    </div>
  </div>
</body>
</html>
"""
    logger.debug(f"[Reader Mode] Rendered HTML document: {len(rendered)} bytes.")
    return rendered
