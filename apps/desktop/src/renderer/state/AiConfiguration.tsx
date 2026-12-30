import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type { AiConfigStatus } from '@evidence/desktop-contracts/aiConfig';
import {
  SettingsModal,
  type SettingsTab,
} from '../components/settings/SettingsModal';
import type { EvidenceProjectSummary } from '@evidence/desktop-contracts/projects';
import {
  activeCommandLayer,
  commandKeys,
  useCommandHotkeys,
} from '@evidence/desktop-ui-kit';

type SettingsWorkspace = Pick<EvidenceProjectSummary, 'rootPath' | 'name'>;

const AiConfigurationContext = createContext<{
  status: AiConfigStatus | null;
  readError: boolean;
  retry: () => void;
  aiConfigured: boolean;
  openSettings: () => void;
  openUnifiedSettings: () => void;
  setWorkspace: (workspace: SettingsWorkspace | null) => void;
  settingsRevision: number;
} | null>(null);

/** Only the app shell knows IPC; features receive boolean/callback ports. */
export const useAiConfiguration = () => useContext(AiConfigurationContext);
export const AiConfigurationProvider = ({
  children,
}: {
  children: ReactNode;
}) => {
  const [result, setStatus] = useState<AiConfigStatus | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const status = result === 'failed' ? null : result;
  const readError = result === 'failed' || Boolean(status?.error);
  const [settingsRequest, setSettingsRequest] = useState<{
    tab: SettingsTab;
    open: boolean;
  }>();
  const setTab = useCallback(
    (tab: SettingsTab) => setSettingsRequest({ tab, open: true }),
    [],
  );
  const [workspace, setWorkspace] = useState<SettingsWorkspace | null>(null);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const openSettings = useCallback(() => setTab('builtin'), [setTab]);
  const openUnifiedSettings = useCallback(() => {
    setSettingsRequest((current) =>
      current?.open
        ? current
        : { tab: workspace ? 'delivery' : 'builtin', open: true },
    );
  }, [workspace]);
  useCommandHotkeys([
    {
      keys: commandKeys.settings,
      run: (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (activeCommandLayer(target)) return;
        event.preventDefault();
        openUnifiedSettings();
      },
    },
  ]);
  useEffect(() => {
    let active = true;
    const api = window.evidenceAPI.aiConfig;
    const unsubscribe = api.onChanged((next) => {
      if (active) setStatus(next);
    });
    const finish = (next: AiConfigStatus | 'failed') => {
      // A settings change may have supplied a newer status while reading.
      if (active) setStatus((current) => current ?? next);
    };
    // The native service caches the model read, including failures.
    void (attempt ? api.reload() : api.getStatus()).then(finish, () =>
      finish('failed'),
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [attempt]);
  return (
    <AiConfigurationContext.Provider
      value={{
        status,
        readError,
        retry: () => {
          setStatus(null);
          setAttempt((current) => current + 1);
        },
        aiConfigured: !readError && status?.isConfigured === true,
        openSettings,
        openUnifiedSettings,
        setWorkspace,
        settingsRevision,
      }}
    >
      {children}
      {settingsRequest ? (
        <SettingsModal
          key={settingsRequest.tab}
          settings={window.evidenceAPI.settings}
          shortcut={
            window.evidenceAPI.system.platform === 'darwin' ? '⌘,' : 'Ctrl+,'
          }
          workspace={workspace}
          onWorkspaceSaved={() => setSettingsRevision((current) => current + 1)}
          initialTab={settingsRequest.tab}
          open={settingsRequest.open}
          api={window.evidenceAPI.aiConfig}
          status={status}
          onStatus={setStatus}
          onClose={() =>
            setSettingsRequest(
              (request) => request && { ...request, open: false },
            )
          }
          onExited={() =>
            setSettingsRequest((request) =>
              request?.open ? request : undefined,
            )
          }
        />
      ) : null}
    </AiConfigurationContext.Provider>
  );
};
