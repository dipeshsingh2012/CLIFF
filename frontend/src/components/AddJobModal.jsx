import React, { useEffect } from "react";
import InAppBrowser from "./InAppBrowser";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";

export default function AddJobModal({ 
  isOpen, 
  onClose, 
  onJobCreated, 
  onOpenStudio = null, 
  jobs = [] 
}) {
  useBodyScrollLock(isOpen);

  useEffect(() => {
    if (!isOpen || !onClose) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-stone-900/50 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white border border-stone-200 w-full max-w-5xl h-[88vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        <InAppBrowser
          jobs={jobs}
          onJobUpdated={() => {
            if (onJobCreated) onJobCreated();
          }}
          onOpenStudio={(job) => {
            if (onClose) onClose();
            if (onOpenStudio) onOpenStudio(job);
          }}
          onClose={onClose}
        />
      </div>
    </div>
  );
}
