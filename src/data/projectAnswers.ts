// Answers the project template should use instead of asking, held only while a
// project is being created. The template asks for them once, by note path.

export interface ProjectAnswersValue {
	status: string;
	area: string;
}

export class ProjectAnswers {
	private readonly pending = new Map<string, ProjectAnswersValue>();

	put(path: string, answers: ProjectAnswersValue): void {
		this.pending.set(path, answers);
	}

	/** Returns the answers once, then forgets them. Null if there are none, so the template asks its questions as usual. */
	take(path: string): ProjectAnswersValue | null {
		const found = this.pending.get(path) ?? null;
		this.pending.delete(path);
		return found;
	}

	has(path: string): boolean {
		return this.pending.has(path);
	}

	/** Always called afterwards, whatever happened. */
	clear(path: string): void {
		this.pending.delete(path);
	}
}
