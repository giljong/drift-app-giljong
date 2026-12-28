export function bindSend(form: HTMLFormElement, input: HTMLTextAreaElement, submit: () => void): void {
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!e.repeat && !input.readOnly) form.requestSubmit();
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });
}

/** One pending draft per task. A lost reply leaves its identity available for retry. */
export class SendRequests {
  private readonly drafts = new Map<string, { text: string; files: string[]; id: string; busy: boolean }>();

  busy(task: string): boolean {
    return !!this.drafts.get(task)?.busy;
  }

  begin(task: string, text: string, files: string[]): string | undefined {
    const old = this.drafts.get(task);
    if (old?.busy || (!text && !files.length)) return;
    if (old && old.text === text && old.files.length === files.length && files.every((f, i) => old.files[i] === f)) {
      old.busy = true;
      return old.id;
    }
    const id = crypto.randomUUID();
    this.drafts.set(task, { text, files: [...files], id, busy: true });
    return id;
  }

  finish(task: string, success: boolean): void {
    const draft = this.drafts.get(task);
    if (success) this.drafts.delete(task);
    else if (draft) draft.busy = false;
  }
}
