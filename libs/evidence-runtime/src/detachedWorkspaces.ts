import { readWorkspaceConfig } from '@evidence/model-io';
import { compactCanonicalJson } from '@evidence/schema';
import { workspaceIdentities } from './lease.js';
import { WorkspaceOwner } from './workspaceOwner.js';
import { workspaceFingerprint } from './workspaces.js';

export function configOf(root: string) {
  return compactCanonicalJson(readWorkspaceConfig(root));
}

type Detached = {
  owner: WorkspaceOwner;
  invalidate: () => void;
  sourceDigest: string;
  config: string;
};

export class DetachedWorkspaces {
  private readonly pending = new Map<string, Detached>();
  private readonly finishing = new Set<Promise<void>>();

  get size() {
    return this.pending.size;
  }

  retire(root: string, job: Detached) {
    const [key] = workspaceIdentities(root);
    this.pending.set(key, job);
    const done = job.owner.pipeline.drain().finally(() => {
      this.finishing.delete(done);
      if (this.pending.get(key) === job) {
        this.pending.delete(key);
        job.owner.release();
      }
    });
    this.finishing.add(done);
    void done.catch(() =>
      console.warn('[artifacts] Failed to finish detached workspace'),
    );
  }

  async acquire(root: string) {
    const [key] = workspaceIdentities(root);
    const job = this.pending.get(key);
    if (!job) return new WorkspaceOwner(root);
    this.pending.delete(key);
    const { owner } = job;
    let reusable: boolean;
    try {
      reusable = await owner.publication.read(async () => {
        job.invalidate();
        owner.assertHeld(root);
        return (
          job.sourceDigest === (await workspaceFingerprint(root)) &&
          job.config === configOf(root)
        );
      });
    } catch {
      reusable = false;
    }
    if (reusable) return owner;
    await owner.pipeline.drain();
    owner.release();
    return new WorkspaceOwner(root);
  }

  async drain() {
    await Promise.all([...this.finishing]);
  }
}
