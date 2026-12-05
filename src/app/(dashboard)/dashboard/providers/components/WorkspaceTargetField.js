import { Select } from "@/shared/components";

/**
 * Workspace picker shown only when more than one workspace is available.
 * Renders nothing when sharing options are unambiguous (single workspace).
 */
export default function WorkspaceTargetField({ value, onChange, workspaces }) {
  if (!workspaces || workspaces.length <= 1) {
    return null;
  }

  return (
    <Select
      label="Connect to workspace"
      placeholder={null}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      options={workspaces.map((workspace) => ({
        value: workspace.id,
        label: workspace.name,
      }))}
    />
  );
}
