import * as vscode from "vscode"
import { basename } from "node:path"
import { InstructionBudget } from "@opencode-ai/core/instruction-budget"

const FILE = "AGENTS.md"
const DEBOUNCE = 150

const isAgents = (doc: vscode.TextDocument) => doc.uri.scheme === "file" && basename(doc.fileName) === FILE

const format = (value: number) => (value < 1000 ? String(value) : `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`)

// Hue 120 is green, 0 is red. The ratio is closeness to the hard cap.
const color = (ratio: number) => {
  const hue = 120 * (1 - Math.min(Math.max(ratio, 0), 1))
  const saturation = 0.85
  const lightness = 0.45
  const a = saturation * Math.min(lightness, 1 - lightness)
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12
    const value = lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, "0")
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

/** Shows the live token count for an open AGENTS.md in the status bar. */
export class InstructionsStatusBar implements vscode.Disposable {
  private readonly bar: vscode.StatusBarItem
  private readonly disposables: vscode.Disposable[] = []
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor() {
    this.bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 98)
    this.bar.name = "Kilo AGENTS.md tokens"
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => this.sync(editor)),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (!isAgents(event.document)) return
        if (vscode.window.activeTextEditor?.document !== event.document) return
        this.schedule(event.document)
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        if (!isAgents(doc)) return
        if (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document !== doc) return
        this.cancel()
        this.bar.hide()
      }),
    )
    this.sync(vscode.window.activeTextEditor)
  }

  dispose() {
    this.cancel()
    for (const item of this.disposables) item.dispose()
    this.bar.dispose()
  }

  private sync(editor: vscode.TextEditor | undefined) {
    if (!editor || !isAgents(editor.document)) {
      this.cancel()
      this.bar.hide()
      return
    }
    this.schedule(editor.document)
  }

  private cancel() {
    if (this.timer === undefined) return
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private schedule(doc: vscode.TextDocument) {
    this.cancel()
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (doc.isClosed) return
      if (vscode.window.activeTextEditor?.document !== doc) return
      this.render(doc)
    }, DEBOUNCE)
  }

  private render(doc: vscode.TextDocument) {
    if (doc.isClosed) return
    const tokens = InstructionBudget.count(doc.getText())
    const ratio = tokens / InstructionBudget.HARD
    const icon =
      tokens >= InstructionBudget.HARD ? "$(error)" : tokens >= InstructionBudget.WARN ? "$(warning)" : "$(shield)"
    this.bar.text = `${icon} ${FILE} ${format(tokens)} / ${format(InstructionBudget.HARD)}`
    this.bar.color = color(ratio)
    this.bar.tooltip = new vscode.MarkdownString(
      [
        "**AGENTS.md token count**",
        "",
        `\`${tokens.toLocaleString("en-US")}\` tokens (cl100k estimate).`,
        `Warning: \`${InstructionBudget.WARN.toLocaleString("en-US")}\`  •  Hard cap: \`${InstructionBudget.HARD.toLocaleString("en-US")}\`.`,
        "",
        tokens > InstructionBudget.HARD
          ? "This file exceeds the hard cap. Kilo sends a pointer instead of the full instructions; the agent reads the file on demand."
          : "The hard cap applies to the combined instruction set, not only this file.",
      ].join("\n"),
    )
    this.bar.show()
  }
}
