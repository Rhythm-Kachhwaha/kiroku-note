/**
 * Kiroku Note — Notes Mode View Controller
 * Thin wrapper that lazy-loads the Preact + TypeScript Notes bundle.
 */

import { apiClient } from '../services/api_client.js';

export class NotesView {
  constructor(router) {
    this.router = router;
    this.keepAlive = true;
    this.container = null;
    this._bundle = null;
    this._mounted = false;
  }

  async mount(container) {
    this.container = container;
    this.container.innerHTML = '<div class="notes-host-root" id="notes-host-root"></div>';
    const root = this.container.querySelector('#notes-host-root');
    if (!root) return;

    this._bundle = await import('./notes_bundle.js');
    this._bundle.mountNotesApp(root, { apiClient, router: this.router });
    this._mounted = true;
  }

  onShow() {}

  onHide() {}

  unmount() {
    const root = this.container?.querySelector('#notes-host-root');
    if (root && this._bundle?.unmountNotesApp) {
      this._bundle.unmountNotesApp(root);
    }
    this._mounted = false;
  }
}
