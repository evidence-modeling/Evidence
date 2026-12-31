import type {
  CanvasLens,
  EvidenceSettingsApi,
} from '@evidence/desktop-contracts/settings';

const legacyKey = 'evidence.canvas.lens';
const legacyCanvasLens = (): CanvasLens | undefined => {
  try {
    const value = localStorage.getItem(legacyKey);
    return value === 'engineering' || value === 'business' ? value : undefined;
  } catch {
    return undefined;
  }
};

export async function loadAppPreferences(api: EvidenceSettingsApi) {
  const legacy = legacyCanvasLens();
  const result = await api.getAppPreferences(legacy);
  if (result.success && legacy !== undefined) {
    try {
      localStorage.removeItem(legacyKey);
    } catch {
      return result;
    }
  }
  return result;
}
