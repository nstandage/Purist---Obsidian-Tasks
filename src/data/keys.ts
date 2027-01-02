// Configurable hotkeys. A binding is written like "Mod+Shift+P"; Mod is ⌘ on
// Apple devices and Ctrl elsewhere.

export const LIST_ACTIONS = {
	up: 'Move selection up',
	down: 'Move selection down',
	extendUp: 'Extend selection up',
	extendDown: 'Extend selection down',
	complete: 'Complete',
	skip: 'Skip this time',
	move: 'Move to project',
	cancel: 'Cancel task',
	delete: 'Delete task',
	edit: 'Edit',
	undo: 'Undo',
	add: 'Add task',
	jump: 'Jump to note',
	jumpProject: 'Jump to project',
} as const;

export const PROCESS_ACTIONS = {
	processMove: 'Move and show next',
	processEditMove: 'Edit details, then move',
	processNewProject: 'Turn into new project',
	processAddToNewProject: 'Add to new project',
	processSkip: 'Skip',
	processComplete: 'Complete',
	processCancel: 'Cancel task',
	processDelete: 'Delete task',
} as const;

export type ListAction = keyof typeof LIST_ACTIONS;
export type ProcessAction = keyof typeof PROCESS_ACTIONS;
export type Action = ListAction | ProcessAction;
export type Bindings = Record<Action, string>;

export const DEFAULT_BINDINGS: Bindings = {
	up: 'ArrowUp',
	down: 'ArrowDown',
	extendUp: 'Shift+ArrowUp',
	extendDown: 'Shift+ArrowDown',
	complete: 'Space',
	skip: 'Shift+X',
	move: 'M',
	cancel: 'Backspace',
	delete: 'Mod+Backspace',
	edit: 'Enter',
	undo: 'Mod+Z',
	add: 'N',
	jump: 'O',
	jumpProject: 'Shift+O',
	processMove: 'Enter',
	processEditMove: 'Mod+Enter',
	processNewProject: 'Mod+Shift+P',
	processAddToNewProject: 'Mod+Shift+N',
	processSkip: 'Mod+ArrowRight',
	processComplete: 'Mod+D',
	processCancel: 'Mod+Backspace',
	processDelete: 'Mod+Shift+Backspace',
};

export interface KeyPress {
	key: string;
	/** Physical key, used when Option/Alt changes the character. */
	code?: string;
	metaKey: boolean;
	ctrlKey: boolean;
	altKey: boolean;
	shiftKey: boolean;
}

const MODIFIERS = ['Mod', 'Ctrl', 'Meta', 'Alt', 'Shift'] as const;

function keyName(press: KeyPress): string {
	if (press.key === ' ') return 'Space';
	const physical = /^(?:Key([A-Z])|Digit(\d))$/.exec(press.code ?? '');
	if (press.altKey && physical) return (physical[1] ?? physical[2]) as string;
	return press.key.length === 1 ? press.key.toUpperCase() : press.key;
}

/** The binding string for a key press, or null for a modifier on its own. */
export function bindingFor(press: KeyPress, isApple: boolean): string | null {
	if (['Meta', 'Control', 'Alt', 'Shift'].includes(press.key)) return null;
	const parts: string[] = [];
	if (isApple ? press.metaKey : press.ctrlKey) parts.push('Mod');
	if (isApple && press.ctrlKey) parts.push('Ctrl');
	if (!isApple && press.metaKey) parts.push('Meta');
	if (press.altKey) parts.push('Alt');
	if (press.shiftKey) parts.push('Shift');
	parts.push(keyName(press));
	return parts.join('+');
}

export function normalizeBinding(binding: string): string {
	const parts = binding.split('+').map((p) => p.trim()).filter(Boolean);
	const key = parts.pop() ?? '';
	const mods = MODIFIERS.filter((m) => parts.some((p) => p.toLowerCase() === m.toLowerCase()));
	return [...mods, key.length === 1 ? key.toUpperCase() : key].join('+');
}

export function matchAction<A extends Action>(
	press: KeyPress,
	bindings: Bindings,
	actions: Record<A, string>,
	isApple: boolean,
): A | null {
	const pressed = bindingFor(press, isApple);
	if (!pressed) return null;
	const found = (Object.keys(actions) as A[]).find(
		(a) => bindings[a] && normalizeBinding(bindings[a]) === pressed,
	);
	return found ?? null;
}

/** Actions that share a binding within the same context. */
export function keyConflicts(bindings: Bindings): Action[][] {
	return [LIST_ACTIONS, PROCESS_ACTIONS].flatMap((context) => {
		const used = new Map<string, Action[]>();
		for (const action of Object.keys(context) as Action[]) {
			if (!bindings[action]) continue;
			const binding = normalizeBinding(bindings[action]);
			used.set(binding, [...(used.get(binding) ?? []), action]);
		}
		return [...used.values()].filter((list) => list.length > 1);
	});
}

const SYMBOLS: Record<string, string> = {
	ArrowUp: '↑',
	ArrowDown: '↓',
	ArrowLeft: '←',
	ArrowRight: '→',
	Enter: '↵',
	Backspace: '⌫',
	Shift: '⇧',
	Alt: '⌥',
	Ctrl: '⌃',
};

export function displayBinding(binding: string, isApple: boolean): string {
	if (!binding) return '';
	const parts = normalizeBinding(binding).split('+');
	if (!isApple) return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+');
	return parts.map((p) => (p === 'Mod' ? '⌘' : (SYMBOLS[p] ?? p))).join('');
}
