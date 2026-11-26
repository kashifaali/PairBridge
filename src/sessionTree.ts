import * as vscode from "vscode";
import { basename } from "node:path";
import type { SessionClient } from "./sessionClient";
import type { FileSharing } from "./fileSharing";
import type { SessionAction } from "./sessionActions";
import {
  actionIcons,
  actionLabels,
  sessionPresentation,
} from "./sessionPresentation";
export interface SessionRow {
  id: string;
  label: string;
  detail?: string;
  icon: string;
  command?: string;
  children?: SessionRow[];
  collapsed?: boolean;
}
export class SessionTree
  implements vscode.TreeDataProvider<SessionRow>, vscode.Disposable
{
  private readonly changes = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changes.event;
  constructor(
    private readonly client: SessionClient,
    private readonly sharing: FileSharing,
    private readonly actions: () => Set<SessionAction>,
    private readonly busy: () => boolean,
    private readonly connecting: () => boolean,
  ) {}
  refresh(): void {
    this.changes.fire();
  }
  getChildren(row?: SessionRow): SessionRow[] {
    if (row) {
      return row.children ?? [];
    }
    const state = sessionPresentation(this.client.state, this.connecting());
    const actionRows = [...this.actions()]
      .filter((action) => action !== "sessionStatus")
      .map((action) => ({
        id: action,
        label: actionLabels[action],
        icon: actionIcons[action],
        command: this.busy() ? undefined : `pairbridge.${action}`,
      }));
    const sharingActions = new Set([
      "configureSharing",
      "shareCurrentFile",
      "shareFiles",
      "stopSharing",
      "openSharedFile",
      "resyncSharedFile",
    ]);
    const rows: SessionRow[] = [
      {
        id: "status",
        label: state.title,
        detail: state.detail,
        icon: state.icon,
      },
      {
        id: "session",
        label: this.busy() ? "Session actions · working…" : "Session actions",
        icon: "organization",
        children: actionRows.filter((row) => !sharingActions.has(row.id)),
      },
    ];
    if (
      this.client.state.kind === "host" ||
      this.client.state.kind === "member"
    ) {
      rows.push({
        id: "people",
        label: "Participants",
        icon: "people",
        children: [
          {
            id: "you",
            label:
              this.client.state.kind === "host"
                ? "You · session host"
                : "You · participant",
            detail: "Host role and file ownership are independent.",
            icon: "account",
          },
          {
            id: "peer",
            label:
              this.client.approvedParticipant?.displayName ??
              (this.client.state.kind === "member"
                ? "Session host"
                : "Waiting for a participant"),
            detail:
              "Display names are provided by participants; identity is not verified.",
            icon: "person",
          },
          ...this.client.pendingRequests.map((request) => ({
            id: request.joinRequestId,
            label: `Pending · ${request.displayName}`,
            detail: "Review this join request before granting access.",
            icon: "watch",
            command: this.busy() ? undefined : "pairbridge.reviewJoinRequests",
          })),
        ],
      });
      rows.push({
        id: "sharing",
        label: "Your sharing",
        icon: "folder",
        children: [
          {
            id: "scope",
            label: this.sharing.reviewedScope
              ? basename(this.sharing.reviewedScope.root) + " · read-only"
              : "No folder shared",
            detail:
              "Only your reviewed folder is exposed. Stop sharing to withdraw it.",
            icon: "shield",
          },
          ...actionRows.filter((row) => sharingActions.has(row.id)),
          ...(this.sharing.reviewedScope
            ? [
                {
                  id: "stopFolder",
                  label: "Stop Sharing Folder",
                  icon: "circle-slash",
                  command: this.busy()
                    ? undefined
                    : "pairbridge.stopSharingFolder",
                },
              ]
            : []),
        ],
      });
    }
    rows.push({
      id: "diagnostics",
      label: "Help and diagnostics",
      icon: "tools",
      collapsed: true,
      children: [
        {
          id: "help",
          label: "Open Safe Diagnostics",
          icon: "output",
          command: "pairbridge.showDiagnostics",
        },
        {
          id: "clear",
          label: "Clear Diagnostics",
          icon: "clear-all",
          command: "pairbridge.clearDiagnostics",
        },
      ],
    });
    return rows;
  }
  getTreeItem(row: SessionRow): vscode.TreeItem {
    const item = new vscode.TreeItem(
      row.label,
      row.children
        ? row.collapsed
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.None,
    );
    item.id = row.id;
    item.iconPath = new vscode.ThemeIcon(row.icon);
    item.tooltip = row.detail ?? row.label;
    item.accessibilityInformation = {
      label: `${row.label}${row.detail ? ". " + row.detail : ""}${row.command ? ". Activate to continue." : ""}`,
    };
    if (row.command) {
      item.command = { command: row.command, title: row.label };
    }
    return item;
  }
  dispose(): void {
    this.changes.dispose();
  }
}
