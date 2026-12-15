import React, { useState, useEffect, useCallback } from "react";
import Navbar from "./components/Navbar";
import KanbanBoard from "./components/KanbanBoard";
import JobDetailModal from "./components/JobDetailModal";
import StudioView from "./components/StudioView";
import MasterResumeBuilder from "./components/MasterResumeBuilder";
import AddJobModal from "./components/AddJobModal";
import InAppBrowser from "./components/InAppBrowser";
import { getJobs, updateJobStatus, deleteJob, checkHealth } from "./api";
import { useAppRoute } from "./router";

export default function App() {
  const { route, navigate, updateParams } = useAppRoute();
  const [jobs, setJobs] = useState([]);
  const [isLoadingJobs, setIsLoadingJobs] = useState(true);
  const [isOnline, setIsOnline] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const currentTab = route.tab;
  const studioSubTab = route.studioSubTab;
  const studioJobId = route.studioJobId ?? (jobs[0]?.id ?? null);

  const rawModalJobId = Number(route.params.get("job"));
  const activeJobModal = Number.isInteger(rawModalJobId) && rawModalJobId > 0
    ? jobs.find((j) => j.id === rawModalJobId) || null
    : null;
  const jobModalView = route.params.get("view") === "browser" ? "browser" : "intel";
  const isAddModalOpen = route.params.get("add") === "1";

  const checkBackendHealth = useCallback(async () => {
    const ok = await checkHealth();
    setIsOnline(ok);
  }, []);

  const fetchJobs = useCallback(async (showLoading = true) => {
    if (showLoading) setIsRefreshing(true);
    try {
      const data = await getJobs();
      setJobs(data);
    } catch (err) {
      console.error("[CLIFF App] Error loading jobs:", err);
    } finally {
      setIsLoadingJobs(false);
      if (showLoading) setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchJobs();
    checkBackendHealth();
    const jobsInterval = setInterval(() => fetchJobs(false), 120000);
    const healthInterval = setInterval(checkBackendHealth, 120000);
    return () => {
      clearInterval(jobsInterval);
      clearInterval(healthInterval);
    };
  }, [fetchJobs, checkBackendHealth]);

  // Keep /studio URL canonical with the resolved job ID once jobs load
  useEffect(() => {
    if (currentTab === "studio" && !route.studioJobId && jobs.length > 0) {
      navigate({
        tab: "studio",
        studioJobId: jobs[0].id,
        studioSubTab,
        params: route.params,
        replace: true,
      });
    }
  }, [currentTab, route.studioJobId, studioSubTab, route.params, jobs, navigate]);

  const handleUpdateStatus = async (jobId, newStatus, notes = null) => {
    try {
      await updateJobStatus(jobId, newStatus, notes);
      await fetchJobs(false);
    } catch (err) {
      console.error(`[CLIFF App] Error updating status for job id=${jobId}:`, err);
    }
  };

  const handleDeleteJob = async (jobId) => {
    if (!window.confirm("Are you sure you want to remove this job from CLIFF?")) return;
    try {
      await deleteJob(jobId);
      if (activeJobModal && activeJobModal.id === jobId) {
        updateParams({ job: null, view: null }, { replace: true });
      }
      await fetchJobs(false);
    } catch (err) {
      console.error(`[CLIFF App] Error deleting job id=${jobId}:`, err);
    }
  };

  const handleSelectTab = (tab) => {
    navigate({
      tab,
      studioJobId: tab === "studio" ? (studioJobId || jobs[0]?.id || null) : null,
      studioSubTab: "resume",
      params: null,
    });
  };

  const handleOpenStudio = (job, subTab = "resume") => {
    navigate({
      tab: "studio",
      studioJobId: job.id,
      studioSubTab: subTab,
      params: null,
    });
  };

  const handleOpenRoadmap = (job) => {
    handleOpenStudio(job, "roadmap");
  };

  // Metrics
  const totalJobsCount = jobs.length;
  const activeCount = jobs.filter((j) => ["Saved", "Applied", "Interviewing"].includes(j.status)).length;
  const avgScore = totalJobsCount > 0 
    ? Math.round(jobs.reduce((acc, curr) => acc + (curr.match_score || 0), 0) / totalJobsCount) 
    : 0;

  return (
    <div className="min-h-screen bg-[#FAF8F5] text-stone-800 flex flex-col font-sans selection:bg-amber-100 selection:text-amber-900">
      
      {/* Top Navbar */}
      <Navbar
        currentTab={currentTab}
        setCurrentTab={handleSelectTab}
        jobsCount={totalJobsCount}
        avgScore={avgScore}
        activeCount={activeCount}
        isOnline={isOnline}
        onOpenAddModal={() => updateParams({ add: "1" }, { replace: false })}
        onRefresh={() => fetchJobs(true)}
        isRefreshing={isRefreshing}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-6">
        
        {currentTab === "pipeline" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between pb-1">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-stone-900">
                  Career Pipeline & Application Tracker
                </h1>
                <p className="text-xs text-stone-500">
                  Visual Kanban board with real-time AI match scores and skills alignment.
                </p>
              </div>
            </div>

            {isLoadingJobs ? (
              <div className="h-64 flex items-center justify-center text-xs text-stone-500">
                Loading saved career opportunities...
              </div>
            ) : (
              <KanbanBoard
                jobs={jobs}
                searchTerm={route.params.get("q") || ""}
                minScore={Number(route.params.get("minScore")) || 0}
                modeFilter={route.params.get("mode") || "ALL"}
                onChangeFilters={(patch) => updateParams(patch, { replace: true })}
                onSelectJob={(job) => updateParams({ job: job.id, view: "intel" }, { replace: false })}
                onUpdateStatus={handleUpdateStatus}
                onDeleteJob={handleDeleteJob}
                onOpenStudio={(job) => handleOpenStudio(job)}
              />
            )}
          </div>
        )}

        {currentTab === "studio" && (
          <StudioView
            jobs={jobs}
            selectedJobId={studioJobId}
            activeSubTab={studioSubTab}
            routeParams={route.params}
            onSelectJobId={(id) =>
              navigate({ tab: "studio", studioJobId: id, studioSubTab, params: null })
            }
            onChangeSubTab={(nextSub) =>
              navigate({ tab: "studio", studioJobId, studioSubTab: nextSub, params: null })
            }
            onUpdateParams={updateParams}
            onSkillGraduated={() => fetchJobs(false)}
          />
        )}

        {currentTab === "resume" && (
          <MasterResumeBuilder
            activeSubTab={route.params.get("view") === "ats" ? "ats" : "builder"}
            onChangeSubTab={(sub) =>
              updateParams({ view: sub === "ats" ? "ats" : null }, { replace: false })
            }
            onMasterUpdated={() => fetchJobs(false)}
          />
        )}

        {currentTab === "browser" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between pb-1">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-stone-900">
                  Instant URL Parser & Reader Studio
                </h1>
                <p className="text-xs text-stone-500">
                  Paste any job link to instantly extract structured requirements, evaluate skill gaps, and view clean formatting without iframe authwalls.
                </p>
              </div>
            </div>
            <div className="min-h-[75vh]">
              <InAppBrowser
                initialUrl={route.params.get("url") || ""}
                initialMode={route.params.get("mode") || "url"}
                onUrlStateChange={(patch) => updateParams(patch, { replace: true })}
                jobs={jobs}
                onJobUpdated={() => fetchJobs()}
                onOpenStudio={(job) => handleOpenStudio(job)}
              />
            </div>
          </div>
        )}

      </main>

      {/* Footer */}
      <footer className="border-t border-stone-200 bg-[#FAF8F5] py-4 px-6 text-center text-xs text-stone-500">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span className="font-medium text-stone-600">CLIFF • Private Local-First Career Intelligence</span>
          <span className="text-[11px] text-stone-400">FastAPI • React • Manifest V3 Extension</span>
        </div>
      </footer>

      {/* Job Detail Side-by-side Modal */}
      {activeJobModal && (
        <JobDetailModal
          key={activeJobModal.id}
          job={activeJobModal}
          viewTab={jobModalView}
          onChangeViewTab={(nextView) => updateParams({ view: nextView }, { replace: true })}
          onClose={() => updateParams({ job: null, view: null }, { replace: false })}
          onUpdateStatus={handleUpdateStatus}
          onOpenStudio={handleOpenStudio}
          onOpenRoadmap={handleOpenRoadmap}
          onDeleteJob={handleDeleteJob}
        />
      )}

      {/* Add Job Modal - Unified Ingestion & AI Reader */}
      <AddJobModal
        isOpen={isAddModalOpen}
        onClose={() => updateParams({ add: null }, { replace: false })}
        onJobCreated={() => fetchJobs()}
        onOpenStudio={(job) => handleOpenStudio(job)}
        jobs={jobs}
      />

    </div>
  );
}
