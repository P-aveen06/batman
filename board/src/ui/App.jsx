import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { getHealth, getProjects, getStatus } from "./api.js";
import { HealthBanner } from "./components/HealthBanner.jsx";
import { Header } from "./components/Header.jsx";
import { KeyDialog } from "./components/KeyDialog.jsx";
import { MorningPopup } from "./components/MorningPopup.jsx";
import { StatusBar } from "./components/StatusBar.jsx";
import { useHeightVariable } from "./use-height-variable.js";
import { useRoute } from "./router.js";
import { usePoll } from "./use-poll.js";

const ProjectsPage = lazy(() => import("./pages/ProjectsPage.jsx"));
const ModulesPage = lazy(() => import("./pages/ModulesPage.jsx"));
const BoardPage = lazy(() => import("./pages/BoardPage.jsx"));
const NewModulePage = lazy(() => import("./pages/NewModulePage.jsx"));
const NewTaskPage = lazy(() => import("./pages/NewTaskPage.jsx"));
const TaskPage = lazy(() => import("./pages/TaskPage.jsx"));
const RunLogPage = lazy(() => import("./pages/RunLogPage.jsx"));
const ReportPage = lazy(() => import("./pages/ReportPage.jsx"));

const pages = {
    projects: ProjectsPage,
    modules: ModulesPage,
    board: BoardPage,
    newModule: NewModulePage,
    newTask: NewTaskPage,
    task: TaskPage,
    runLog: RunLogPage,
    report: ReportPage,
};

function RoutePage({ route, status }) {
    const Page = pages[route.name] ?? ProjectsPage;
    return <Page key={`${route.name}:${JSON.stringify(route.params)}`} params={route.params} status={status} />;
}

export function App() {
    const route = useRoute();
    const [isKeyOpen, setKeyOpen] = useState(false);
    const closeKey = useCallback(() => setKeyOpen(false), []);
    const projects = usePoll(getProjects, { intervalMs: 30000 });
    const status = usePoll(getStatus, { intervalMs: 15000 });
    const health = usePoll(getHealth, { intervalMs: 15000 });
    const topRef = useRef(null);
    useHeightVariable(topRef, "--app-top-height");

    useEffect(() => {
        const openKey = () => setKeyOpen(true);
        window.addEventListener("batman:key-needed", openKey);
        return () => window.removeEventListener("batman:key-needed", openKey);
    }, []);

    return (
        <div className="app">
            <a className="skip-link" href="#main">Skip to content</a>
            <div className="app-top" ref={topRef}>
                <Header projects={projects.data} route={route} usage={status.data?.usage} />
                {route.name !== "report" && (
                    <StatusBar status={status.data} projects={projects.data} error={status.error} isLoading={status.isLoading} />
                )}
            </div>
            <main id="main" className="page-frame" tabIndex={-1}>
                <HealthBanner health={health.data} projects={projects.data} />
                <Suspense fallback={<p className="page muted">Loading…</p>}>
                    <RoutePage route={route} status={status.data} />
                </Suspense>
            </main>
            <MorningPopup route={route} />
            <KeyDialog open={isKeyOpen} onClose={closeKey} />
        </div>
    );
}
