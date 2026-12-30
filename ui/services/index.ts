import { desktopCommand } from './desktop';
import { demoService } from './demo';
import { TauriService } from './tauri';
import type { NixFlashService } from './types';

const runningInTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in (window as unknown as Record<string, unknown>);
const defaultService: NixFlashService = runningInTauri ? new TauriService(desktopCommand) : demoService;

export default defaultService;
