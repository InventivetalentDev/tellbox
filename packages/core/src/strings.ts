export type Strings = {
	title: string; close: string; loading: string; loadFailed: string; retry: string;
	categoryLegend: string; categories: Record<string, string>;
	ratingLegend: string; thumbsUp: string; thumbsDown: string; star: string;
	message: string; messageOptional: string; contact: string; contactHint: string;
	system: string; systemPreview: string;
	privacy: string; privacyLink: string; poweredBy: string;
	send: string; sending: string;
	success: string; reference: string; copy: string; copied: string; done: string;
	errors: Record<string, string>;
};

export const strings: { en: Strings; de: Strings } = {
	en: {
		title: 'Send feedback',
		close: 'Close',
		loading: 'Loading form…',
		loadFailed: 'The feedback form couldn’t load.',
		retry: 'Retry',
		categoryLegend: 'Category',
		categories: { bug: 'Bug report', feature: 'Feature suggestion', general: 'General feedback' },
		ratingLegend: 'Rating',
		thumbsUp: 'Thumbs up',
		thumbsDown: 'Thumbs down',
		star: '{n} of 5',
		message: 'Message',
		messageOptional: 'Message (optional)',
		contact: 'Email (optional)',
		contactHint: 'Include an email address if you’d like a reply.',
		system: 'Include system information',
		systemPreview: 'Preview system information',
		privacy: 'Your feedback is shared with the site team.',
		privacyLink: 'Privacy policy',
		poweredBy: 'Powered by tellbox',
		send: 'Send',
		sending: 'Sending…',
		success: 'Feedback sent.',
		reference: 'Reference',
		copy: 'Copy',
		copied: 'Copied',
		done: 'Done',
		errors: {
			network: 'The connection failed. Try sending again.',
			rate_limited: 'Too many submissions. Try again later.',
			verification_failed: 'Verification failed. Try sending again.',
			verification_unavailable: 'Verification is unavailable. Try again later.',
			form_changed: 'The form changed. Review your feedback and send it again.',
			message_required: 'Enter a message.',
			empty: 'Enter a message or choose a rating.',
			too_large: 'The feedback is too large to send.',
			generic: 'Feedback couldn’t be sent. Try again.',
		},
	},
	de: {
		title: 'Feedback senden',
		close: 'Schließen',
		loading: 'Formular wird geladen…',
		loadFailed: 'Das Feedbackformular konnte nicht geladen werden.',
		retry: 'Erneut versuchen',
		categoryLegend: 'Kategorie',
		categories: { bug: 'Fehler melden', feature: 'Funktion vorschlagen', general: 'Allgemeines Feedback' },
		ratingLegend: 'Bewertung',
		thumbsUp: 'Daumen hoch',
		thumbsDown: 'Daumen runter',
		star: '{n} von 5',
		message: 'Nachricht',
		messageOptional: 'Nachricht (optional)',
		contact: 'E-Mail-Adresse (optional)',
		contactHint: 'Für eine Antwort eine E-Mail-Adresse angeben.',
		system: 'Systeminformationen mitsenden',
		systemPreview: 'Vorschau der Systeminformationen',
		privacy: 'Das Feedback geht an das Team der Website.',
		privacyLink: 'Datenschutzerklärung',
		poweredBy: 'Powered by tellbox',
		send: 'Senden',
		sending: 'Wird gesendet…',
		success: 'Feedback gesendet.',
		reference: 'Referenz',
		copy: 'Kopieren',
		copied: 'Kopiert',
		done: 'Fertig',
		errors: {
			network: 'Die Verbindung ist fehlgeschlagen. Bitte erneut senden.',
			rate_limited: 'Zu viele Einsendungen. Bitte später erneut versuchen.',
			verification_failed: 'Die Überprüfung ist fehlgeschlagen. Bitte erneut senden.',
			verification_unavailable: 'Die Überprüfung ist nicht verfügbar. Bitte später erneut versuchen.',
			form_changed: 'Das Formular wurde geändert. Bitte das Feedback prüfen und erneut senden.',
			message_required: 'Bitte eine Nachricht eingeben.',
			empty: 'Bitte eine Nachricht eingeben oder eine Bewertung auswählen.',
			too_large: 'Das Feedback ist zu groß zum Senden.',
			generic: 'Das Feedback konnte nicht gesendet werden. Bitte erneut versuchen.',
		},
	},
};

export function resolveLang(attr?: string | null): 'en' | 'de' {
	const lang = attr || document.documentElement.lang || navigator.language;
	return lang?.split('-')[0].toLowerCase() === 'de' ? 'de' : 'en';
}
