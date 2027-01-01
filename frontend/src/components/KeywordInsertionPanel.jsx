import React, { useState } from 'react';
import { Copy, CheckCircle, AlertCircle, Target, FileText, Sparkles } from 'lucide-react';

const KeywordCard = ({ insight, onCopy }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(insight.ai_recommendation);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    if (onCopy) onCopy(insight.ai_recommendation);
  };

  const getScoreColor = (score) => {
    if (score >= 0.8) return 'text-green-600 bg-green-50 border-green-200';
    if (score >= 0.4) return 'text-yellow-600 bg-yellow-50 border-yellow-200';
    return 'text-red-600 bg-red-50 border-red-200';
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden mb-4 transition-all hover:shadow-md">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
        <div className="flex items-center gap-2">
          <span className={`text-xs font-bold px-2 py-1 rounded-full border ${getScoreColor(insight.match_score)}`}>
            {Math.round(insight.match_score * 100)}% Match
          </span>
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
            {insight.category}
          </span>
        </div>
        <h3 className="font-bold text-slate-800 text-lg">{insight.keyword}</h3>
      </div>

      <div className="p-4 space-y-4">
        {/* JD Context Section */}
        <div className="flex gap-3">
          <div className="mt-1">
            <Target className="w-4 h-4 text-blue-500" />
          </div>
          <div className="flex-1">
            <p className="text-[10px] font-bold text-slate-400 uppercase mb-1 tracking-tight">What JD Says / Expects</p>
            <p className="text-sm text-slate-700 italic leading-relaxed">
              "{insight.jd_context}"
            </p>
          </div>
        </div>

        {/* Resume Context Section */}
        <div className="flex gap-3">
          <div className="mt-1">
            <FileText className="w-4 h-4 text-slate-400" />
          </div>
          <div className="flex-1">
            <p className="text-[10px] font-bold text-slate-400 uppercase mb-1 tracking-tight">What Your Resume Says</p>
            {insight.resume_context && insight.resume_context !== "Not found in resume" ? (
              <p className="text-sm text-slate-700 leading-relaxed">
                "{insight.resume_context}"
              </p>
            ) : (
              <div className="flex items-center gap-1.5 text-amber-600 bg-amber-50 w-fit px-2 py-0.5 rounded text-xs font-semibold">
                <AlertCircle className="w-3.5 h-3.5" />
                Gap Detected: Missing in current resume
              </div>
            )}
          </div>
        </div>

        {/* AI Recommendation Section */}
        <div className="mt-4 pt-4 border-t border-dashed border-slate-200">
          <div className="flex items-center gap-2 mb-2">
            <Sparkles className="w-4 h-4 text-purple-500" />
            <p className="text-[10px] font-bold text-purple-600 uppercase tracking-tight">AI Recommended Phrase</p>
          </div>
          <div className="relative group">
            <div className="bg-purple-50/30 border border-purple-100 rounded-lg p-3 text-sm text-slate-800 leading-relaxed pr-12">
              {insight.ai_recommendation}
            </div>
            <button
              onClick={handleCopy}
              className="absolute top-2 right-2 p-2 rounded-md bg-white border border-purple-200 text-purple-600 hover:bg-purple-600 hover:text-white transition-all shadow-sm"
              title="Copy to clipboard"
            >
              {copied ? <CheckCircle className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const KeywordInsertionPanel = ({ keywords, onKeywordAction }) => {
  if (!keywords || keywords.length === 0) {
    return (
      <div className="text-center py-16 bg-slate-50 rounded-2xl border-2 border-dashed border-slate-200">
        <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-slate-100 text-slate-400 mb-4">
          <Target className="w-6 h-6" />
        </div>
        <p className="text-slate-500 font-medium">No keyword insights available for this analysis.</p>
        <p className="text-slate-400 text-sm">Upload a job description to start optimizing.</p>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto pb-12">
      <div className="mb-8">
        <h2 className="text-3xl font-extrabold text-slate-900 tracking-tight">Keyword Optimization</h2>
        <p className="text-slate-500 mt-2 text-lg">
          Bridge the gap between your experience and the job requirements.
        </p>
      </div>
      
      <div className="space-y-4">
        {keywords.map((keyword, index) => (
          <KeywordCard 
            key={`${keyword.keyword}-${index}`} 
            insight={keyword} 
            onCopy={onKeywordAction}
          />
        ))}
      </div>
    </div>
  );
};

export default KeywordInsertionPanel;
