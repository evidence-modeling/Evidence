import {
  WorkbenchDialog,
  Input,
  Label,
  Button,
  SelectField,
  SelectItem,
} from '@evidence/desktop-ui-kit';
import { useState } from 'react';

import type {
  EvidenceProjectSummary,
  ProjectTemplateId,
  ProjectTemplateMeta,
} from '@evidence/desktop-contracts/projects';

import {
  DEFAULT_PROJECT_NAME,
  ProjectLocation,
  useProjectLocation,
} from './projectLocation';

export interface CreateProjectModalProps {
  templates: readonly ProjectTemplateMeta[];
  /** Template the dashboard already had in mind, if any. */
  initialTemplateId: ProjectTemplateId;
  homeDirectory?: string;
  baseDirectory?: string;
  warnUnsentSource?: boolean;
  onCreated: (project: EvidenceProjectSummary) => void;
  onClose: () => void;
  open?: boolean;
  onExited?: () => void;
}

/** Create at the suggested path unless the user explicitly changes location. */
export const CreateProjectModal = ({
  templates,
  initialTemplateId,
  homeDirectory,
  baseDirectory,
  warnUnsentSource,
  onCreated,
  onClose,
  open,
  onExited,
}: CreateProjectModalProps) => {
  const [name, setName] = useState(DEFAULT_PROJECT_NAME);
  const [templateId, setTemplateId] =
    useState<ProjectTemplateId>(initialTemplateId);
  const selected = templates.find(({ id }) => id === templateId)!;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<EvidenceProjectSummary>();
  const projectName = name.trim() || DEFAULT_PROJECT_NAME;
  const location = useProjectLocation(projectName, baseDirectory);
  const blocked = busy || location.choosing;

  const submit = async () => {
    if (blocked || (!created && !location.destination)) return;
    setBusy(true);
    setError(null);
    const api = window.evidenceAPI.projects;
    try {
      let project = created;
      if (!project && location.destination) {
        const result = await api.create({
          ...location.destination,
          name: projectName,
          templateId,
        });
        if (!result.success) {
          location.refresh();
          throw new Error(result.error);
        }
        project = result.project;
        setCreated(project);
        onCreated(project);
      }
      if (!project) return;
      await api.openEditorWindow(project.rootPath);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '请重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <WorkbenchDialog
      size="md"
      open={open}
      onExited={onExited}
      title="新建项目"
      description="选择业务模板和保存位置。创建后在工作台打开。"
      busy={blocked}
      onClose={onClose}
    >
      <form
        className="flex min-h-0 flex-col gap-3 overflow-auto"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="create-project-name">项目名称</Label>
          <Input
            id="create-project-name"
            name="modelName"
            data-dialog-autofocus=""
            value={name}
            disabled={blocked}
            readOnly={Boolean(created)}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="create-template">业务模板</Label>
          <SelectField
            id="create-template"
            value={templateId}
            disabled={blocked || Boolean(created)}
            onValueChange={(value) => {
              const template = templates.find(({ id }) => id === value);
              if (template) setTemplateId(template.id);
            }}
          >
            {templates.map(({ id, name }) => (
              <SelectItem key={id} value={id}>
                {name}
              </SelectItem>
            ))}
          </SelectField>
          <p className="text-xs text-secondary-foreground">
            {selected.description}
          </p>
          <p className="text-xs text-muted-foreground">
            {selected.entityCount} 业务对象 · {selected.relationshipCount} 关系
            · {selected.ruleCount} 规则
          </p>
        </div>
        <ProjectLocation
          location={location}
          homeDirectory={homeDirectory}
          disabled={blocked}
          rootPath={created?.rootPath}
        />
        {error && (
          <p
            role="alert"
            className="rounded-md border border-destructive-border bg-destructive-subtle px-3 py-2 text-xs whitespace-pre-wrap text-destructive"
          >
            {created ? '项目已创建，但未能打开工作台。' : '无法新建项目。'}
            {error}
          </p>
        )}
        {warnUnsentSource && (
          <p className="text-xs text-muted-foreground">
            打开工作台后首页将关闭。首页原文不会带入新项目或发送给
            AI。若原文未同步，请先返回首页复制原文。
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={blocked} onClick={onClose}>
            {created ? '关闭' : '取消'}
          </Button>
          <Button
            type="submit"
            variant="default"
            size="md"
            disabled={blocked || (!created && !location.destination)}
            loading={busy}
          >
            {warnUnsentSource
              ? created
                ? '继续打开工作台'
                : '继续创建项目'
              : created
                ? '重试打开工作台'
                : '创建并打开工作台'}
          </Button>
        </div>
      </form>
    </WorkbenchDialog>
  );
};
