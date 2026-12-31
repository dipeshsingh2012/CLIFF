import React, { useState } from "react";
import { Copy, Check, RefreshCw, Pencil, X, Cpu, Clock } from "lucide-react";
import AiLatencyBadge from "./AiLatencyBadge";

function formatTokenCount(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return "0";
  return num >= 1000 ? `${(num / 1000).toFixed(1)}k` : String(Math.round(num));
}

const FALLBACK_USD_TO_INR = 86;

function formatCostInr(tokenUsage) {
  if (!tokenUsage) return "";
  const rawInr = Number(tokenUsage.estimated_cost_inr);
  const rawUsd = Number(tokenUsage.estimated_cost_usd);
  const inr = Number.isFinite(rawInr) && rawInr > 0
    ? rawInr
    : Number.isFinite(rawUsd) && rawUsd > 0
      ? rawUsd * FALLBACK_USD_TO_INR
      : 0;
  if (inr <= 0) return "";
  if (inr < 0.01) return "<₹0.01";
  if (inr < 1) return `₹${inr.toFixed(2)}`;
  return `₹${inr.toFixed(2)}`;
}

function formatMessageTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export default function CoachMessageBubble({
  message,
  index,
  isSending = false,
  onRetry,
  onEditMessage,
}) {
  const isUser = message.role === "user";
  const [copied, setCopied] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState(message.content || "");

  const handleCopy = () => {
    navigator.clipboard.writeText(message.content || "");
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const handleCopyId = () => {
    if (!message.id) return;
    const copyVal = message.trace_id ? `${message.id} (${message.trace_id})` : message.id;
    navigator.clipboard.writeText(copyVal);
    setCopiedId(true);
    window.setTimeout(() => setCopiedId(false), 1500);
  };

  const handleSaveEdit = () => {
    const trimmed = editText.trim();
    if (!trimmed) return;
    setIsEditing(false);
    if (onEditMessage) onEditMessage(index, trimmed, isUser);
  };

  const formattedTime = formatMessageTime(message.created_at);

  return (
    <div className={`flex flex-col ${isUser ? "items-end" : "items-start"} gap-1`}>
      <div
        className={`max-w-[90%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
          isUser
            ? "bg-[#C25E38] text-white"
            : "bg-[#FAF8F5] text-stone-800 border border-stone-200"
        }`}
      >
        {isEditing ? (
          <div className="space-y-2 min-w-[240px]">
            <textarea
              rows={3}
              aria-label={isUser ? "Edit your message" : "Edit AI response"}
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              className="w-full rounded-lg border border-stone-300 bg-white p-2 text-xs text-stone-900 focus:outline-none focus:border-[#C25E38] resize-y"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setEditText(message.content || "");
                  setIsEditing(false);
                }}
                className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-md bg-stone-200 hover:bg-stone-300 text-stone-700 font-medium"
              >
                <X className="w-3 h-3" />
                <span>Cancel</span>
              </button>
              <button
                type="button"
                disabled={isSending || !editText.trim()}
                onClick={handleSaveEdit}
                className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-md bg-[#2C6E49] hover:bg-[#23583A] text-white font-semibold disabled:opacity-50"
              >
                <Check className="w-3 h-3" />
                <span>{isUser ? "Save & Resend" : "Save"}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="whitespace-pre-wrap">{message.content}</div>
        )}
      </div>

      {/* Metadata + Action Bar */}
      <div className="flex flex-wrap items-center gap-2 px-1 text-[10px] text-stone-400">
        {message.id && (
          <button
            type="button"
            onClick={handleCopyId}
            title={
              message.trace_id
                ? `Click to copy ID: ${message.id} | Trace: ${message.trace_id}`
                : `Click to copy message ID: ${message.id}`
            }
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-stone-50 hover:bg-stone-100 text-stone-500 border border-stone-200 font-mono transition-colors"
          >
            <span>#{message.id}</span>
            {copiedId && <Check className="w-2.5 h-2.5 text-[#2C6E49]" />}
          </button>
        )}
        {!isUser && message.model_name && (
          <span
            title={`Model: ${message.model_name}`}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 border border-stone-200 font-mono"
          >
            <Cpu className="w-2.5 h-2.5 text-stone-500" />
            <span>{message.model_name}</span>
          </span>
        )}
        {!isUser && <AiLatencyBadge durationMs={message.duration_ms} />}
        {!isUser && message.token_usage?.total_tokens > 0 && (() => {
          const costLabel = formatCostInr(message.token_usage);
          return (
            <span
              title={`Prompt: ${Number(message.token_usage.prompt_tokens || 0).toLocaleString()} tokens | Output: ${Number(message.token_usage.output_tokens || 0).toLocaleString()} tokens | Total: ${Number(message.token_usage.total_tokens || 0).toLocaleString()} tokens${costLabel ? ` | Est. Cost: ${costLabel}` : ""}`}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 border border-stone-200 font-mono"
            >
              <span>
                {formatTokenCount(message.token_usage.prompt_tokens)} in · {formatTokenCount(message.token_usage.output_tokens)} out
                {costLabel ? ` · ${costLabel}` : ""}
              </span>
            </span>
          );
        })()}
        {formattedTime && (
          <span className="inline-flex items-center gap-0.5" title={message.created_at}>
            <Clock className="w-2.5 h-2.5" />
            <span>{formattedTime}</span>
          </span>
        )}
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy message"
          title="Copy message"
          className="inline-flex items-center gap-0.5 hover:text-stone-700 transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-[#2C6E49]" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
        <button
          type="button"
          disabled={isSending}
          onClick={() => {
            setEditText(message.content || "");
            setIsEditing(true);
          }}
          aria-label={isUser ? "Edit and resend message" : "Edit AI message"}
          title={isUser ? "Edit prompt and resend" : "Edit AI message"}
          className="inline-flex items-center gap-0.5 hover:text-stone-700 disabled:opacity-40 transition-colors"
        >
          <Pencil className="w-3 h-3" />
          <span>Edit</span>
        </button>
        {onRetry && (
          <button
            type="button"
            disabled={isSending}
            onClick={() => onRetry(index, isUser)}
            aria-label={isUser ? "Retry sending this prompt" : "Retry AI response"}
            title={isUser ? "Resend this prompt" : "Regenerate this AI response"}
            className="inline-flex items-center gap-0.5 hover:text-[#C25E38] disabled:opacity-40 transition-colors"
          >
            <RefreshCw className={`w-3 h-3 ${isSending ? "animate-spin" : ""}`} />
            <span>Retry</span>
          </button>
        )}
      </div>
    </div>
  );
}
