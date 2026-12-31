import React from "react";
import { Building2, ExternalLink, Globe, Star } from "lucide-react";

function isSafeHttpUrl(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url.trim());
}

export default function CompanyReviewCard({ job }) {
  const reviews = job?.company_reviews || {};
  const rating = reviews.rating || "";
  const reviewCount = reviews.review_count || "";
  const reviewsUrl = isSafeHttpUrl(reviews.reviews_url) ? reviews.reviews_url : "";
  const websiteUrl = isSafeHttpUrl(reviews.website_url)
    ? reviews.website_url
    : isSafeHttpUrl(job?.company_url)
      ? job.company_url
      : "";
  const legalName = reviews.legal_name || "";
  const reviewSource = reviews.source || "Company Reviews";

  const hasContent = Boolean(rating || reviewCount || reviewsUrl || websiteUrl || legalName || job?.company_industry);
  if (!hasContent) return null;

  return (
    <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-3 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500 flex items-center gap-1.5">
          <Building2 className="w-3.5 h-3.5 text-stone-400" />
          <span>Company &amp; Reviews</span>
        </span>
        {reviewsUrl && (
          <span className="text-[10px] font-semibold text-stone-400">{reviewSource}</span>
        )}
      </div>

      <div className="flex items-start gap-3">
        {job.company_logo ? (
          <img
            src={job.company_logo}
            alt={job.company}
            className="w-10 h-10 rounded-lg object-contain bg-white border border-stone-200 p-1 shrink-0"
            onError={(e) => { e.target.style.display = "none"; }}
          />
        ) : (
          <div className="w-10 h-10 rounded-lg bg-stone-100 border border-stone-200 flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5 text-stone-400" />
          </div>
        )}

        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-sm font-bold text-stone-900 truncate">{job.company}</div>
          {(rating || reviewCount || reviewsUrl) && (
            <div className="flex flex-wrap items-center gap-2">
              {rating && (
                <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                  <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                  <span>{rating}</span>
                </span>
              )}
              {reviewsUrl ? (
                <a
                  href={reviewsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#0A66C2] hover:underline"
                >
                  <span>{reviewCount || "View Reviews"}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : (
                reviewCount && <span className="text-xs text-stone-500 font-medium">{reviewCount}</span>
              )}
            </div>
          )}
          {legalName && (
            <div className="text-[11px] text-stone-500 leading-snug">{legalName}</div>
          )}
          {(job.company_industry || job.company_size) && (
            <div className="text-[11px] text-stone-500">
              {[job.company_industry, job.company_size].filter(Boolean).join(" • ")}
            </div>
          )}
        </div>
      </div>

      {(websiteUrl || reviewsUrl) && (
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-stone-100">
          {websiteUrl && (
            <a
              href={websiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700 hover:text-stone-900 bg-[#FAF8F5] hover:bg-stone-100 border border-stone-200 px-2.5 py-1 rounded-lg transition-colors"
            >
              <Globe className="w-3.5 h-3.5 text-stone-500" />
              <span>Company Link</span>
              <ExternalLink className="w-3 h-3 text-stone-400" />
            </a>
          )}
          {reviewsUrl && (
            <a
              href={reviewsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2.5 py-1 rounded-lg transition-colors"
            >
              <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
              <span>Read Reviews</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}
