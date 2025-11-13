import browser from './browser-polyfill';
import { isValidUrl, isBlankPage } from './active-tab-manager';
import { extractPageContent, initializePageContent } from './content-extractor';
import { compileTemplate } from './template-compiler';
import { generateFrontmatter, saveToObsidian } from './obsidian-note-creator';
import { loadSettings, generalSettings, incrementStat } from './storage-utils';
import { loadTemplates } from '../managers/template-manager';
import { Template, BatchClipResult, BatchClipProgress } from '../types/types';

/**
 * Query all tabs in the current window
 * @returns Array of tab objects that can be clipped
 */
export async function getAllClippableTabs(): Promise<browser.Tabs.Tab[]> {
	const tabs = await browser.tabs.query({ currentWindow: true });

	// Filter out non-http(s) tabs and blank pages
	return tabs.filter(tab =>
		tab.url &&
		isValidUrl(tab.url) &&
		!isBlankPage(tab.url) &&
		tab.id !== undefined
	);
}

/**
 * Performs batch clipping of multiple tabs
 * @param tabIds - Array of tab IDs to clip
 * @param template - Template to use (defaults to first template)
 * @param onProgress - Callback for progress updates
 * @returns Batch clip progress with results
 */
export async function batchClipTabs(
	tabIds: number[],
	template?: Template,
	onProgress?: (progress: BatchClipProgress) => void
): Promise<BatchClipProgress> {
	await loadSettings();

	const templates = await loadTemplates();
	if (!templates || templates.length === 0) {
		throw new Error('No templates available');
	}

	const clipTemplate = template || templates[0];

	const progress: BatchClipProgress = {
		total: tabIds.length,
		completed: 0,
		failed: 0,
		results: []
	};

	// Determine if we should clip as separate notes or combined
	const mode = generalSettings.batchClipMode;
	const delay = generalSettings.batchProcessingDelay;

	if (mode === 'combined') {
		// Clip all tabs into a single combined note
		return await batchClipCombined(tabIds, clipTemplate, delay, onProgress);
	} else {
		// Clip each tab as a separate note
		return await batchClipSeparate(tabIds, clipTemplate, delay, onProgress);
	}
}

/**
 * Clips each tab as a separate note
 */
async function batchClipSeparate(
	tabIds: number[],
	template: Template,
	delay: number,
	onProgress?: (progress: BatchClipProgress) => void
): Promise<BatchClipProgress> {
	const progress: BatchClipProgress = {
		total: tabIds.length,
		completed: 0,
		failed: 0,
		results: []
	};

	for (const tabId of tabIds) {
		try {
			// Get tab info
			const tab = await browser.tabs.get(tabId);
			if (!tab.url) {
				throw new Error('Tab has no URL');
			}

			// Extract page content
			const extractedContent = await extractPageContent(tabId);
			if (!extractedContent) {
				throw new Error('Failed to extract page content');
			}

			// Initialize page content with variables
			const initialized = await initializePageContent(
				extractedContent.content,
				extractedContent.selectedHtml,
				extractedContent.extractedContent,
				tab.url,
				extractedContent.schemaOrgData,
				extractedContent.fullHtml,
				extractedContent.highlights,
				extractedContent.title,
				extractedContent.author,
				extractedContent.description,
				extractedContent.favicon,
				extractedContent.image,
				extractedContent.published,
				extractedContent.site,
				extractedContent.wordCount,
				extractedContent.metaTags
			);
			const variables = initialized.currentVariables;

			// Compile note name
			const noteName = await compileTemplate(tabId, template.noteNameFormat, variables, tab.url);

			// Compile note content
			const noteContent = await compileTemplate(tabId, template.noteContentFormat, variables, tab.url);

			// Generate frontmatter
			const frontmatter = await generateFrontmatter(template.properties || []);
			const fileContent = frontmatter + noteContent;

			// Determine vault and path
			const vault = template.vault || (generalSettings.vaults.length > 0 ? generalSettings.vaults[0] : '');
			const path = template.path || '';

			// Save to Obsidian
			await saveToObsidian(fileContent, noteName, path, vault, template.behavior);

			// Update stats
			await incrementStat('addToObsidian', vault, path, tab.url, extractedContent.title);

			// Add successful result
			progress.results.push({
				tabId,
				url: tab.url,
				title: extractedContent.title,
				success: true
			});
			progress.completed++;

			// Send visual feedback
			try {
				await browser.tabs.sendMessage(tabId, {
					action: 'showClipFeedback',
					success: true
				});
			} catch (e) {
				// Ignore if content script can't receive message
			}

		} catch (error) {
			console.error(`Error clipping tab ${tabId}:`, error);

			const tab = await browser.tabs.get(tabId).catch(() => null);
			progress.results.push({
				tabId,
				url: tab?.url || 'unknown',
				success: false,
				error: error instanceof Error ? error.message : 'Unknown error'
			});
			progress.failed++;

			// Send error feedback
			try {
				await browser.tabs.sendMessage(tabId, {
					action: 'showClipFeedback',
					success: false
				});
			} catch (e) {
				// Ignore
			}
		}

		// Notify progress
		if (onProgress) {
			onProgress({ ...progress });
		}

		// Add delay between clips to avoid overwhelming the system
		if (delay > 0 && progress.completed + progress.failed < progress.total) {
			await new Promise(resolve => setTimeout(resolve, delay));
		}
	}

	return progress;
}

/**
 * Clips all tabs into a single combined note
 */
async function batchClipCombined(
	tabIds: number[],
	template: Template,
	delay: number,
	onProgress?: (progress: BatchClipProgress) => void
): Promise<BatchClipProgress> {
	const progress: BatchClipProgress = {
		total: tabIds.length,
		completed: 0,
		failed: 0,
		results: []
	};

	let combinedContent = '';
	const properties = template.properties || [];

	for (const tabId of tabIds) {
		try {
			// Get tab info
			const tab = await browser.tabs.get(tabId);
			if (!tab.url) {
				throw new Error('Tab has no URL');
			}

			// Extract page content
			const extractedContent = await extractPageContent(tabId);
			if (!extractedContent) {
				throw new Error('Failed to extract page content');
			}

			// Initialize page content with variables
			const initialized = await initializePageContent(
				extractedContent.content,
				extractedContent.selectedHtml,
				extractedContent.extractedContent,
				tab.url,
				extractedContent.schemaOrgData,
				extractedContent.fullHtml,
				extractedContent.highlights,
				extractedContent.title,
				extractedContent.author,
				extractedContent.description,
				extractedContent.favicon,
				extractedContent.image,
				extractedContent.published,
				extractedContent.site,
				extractedContent.wordCount,
				extractedContent.metaTags
			);
			const variables = initialized.currentVariables;

			// Compile note content for this tab
			const noteContent = await compileTemplate(tabId, template.noteContentFormat, variables, tab.url);

			// Add section separator and content
			combinedContent += `\n\n## ${extractedContent.title || tab.url}\n\n`;
			combinedContent += noteContent;

			// Mark as successful
			progress.results.push({
				tabId,
				url: tab.url,
				title: extractedContent.title,
				success: true
			});
			progress.completed++;

			// Send visual feedback
			try {
				await browser.tabs.sendMessage(tabId, {
					action: 'showClipFeedback',
					success: true
				});
			} catch (e) {
				// Ignore
			}

		} catch (error) {
			console.error(`Error processing tab ${tabId}:`, error);

			const tab = await browser.tabs.get(tabId).catch(() => null);
			progress.results.push({
				tabId,
				url: tab?.url || 'unknown',
				success: false,
				error: error instanceof Error ? error.message : 'Unknown error'
			});
			progress.failed++;

			// Send error feedback
			try {
				await browser.tabs.sendMessage(tabId, {
					action: 'showClipFeedback',
					success: false
				});
			} catch (e) {
				// Ignore
			}
		}

		// Notify progress
		if (onProgress) {
			onProgress({ ...progress });
		}

		// Add delay between processing tabs
		if (delay > 0 && progress.completed + progress.failed < progress.total) {
			await new Promise(resolve => setTimeout(resolve, delay));
		}
	}

	// Save the combined note
	if (progress.completed > 0) {
		try {
			const frontmatter = await generateFrontmatter(properties);
			const fileContent = frontmatter + combinedContent;

			// Use a generic note name for combined clips
			const noteName = `Batch Clip ${new Date().toISOString().split('T')[0]}`;
			const vault = template.vault || (generalSettings.vaults.length > 0 ? generalSettings.vaults[0] : '');
			const path = template.path || '';

			await saveToObsidian(fileContent, noteName, path, vault, template.behavior);

			// Update stats for combined clip
			await incrementStat('addToObsidian', vault, path, '', noteName);
		} catch (error) {
			console.error('Error saving combined note:', error);
			// Mark all as failed if saving the combined note fails
			for (const result of progress.results) {
				if (result.success) {
					result.success = false;
					result.error = 'Failed to save combined note';
					progress.failed++;
					progress.completed--;
				}
			}
		}
	}

	return progress;
}

/**
 * Performs a batch clip of all tabs in the current window
 * @param showNotifications - Whether to show notifications
 * @returns Batch clip progress
 */
export async function batchClipAllTabs(showNotifications: boolean = true): Promise<BatchClipProgress> {
	const tabs = await getAllClippableTabs();
	const tabIds = tabs.map(tab => tab.id!);

	if (tabIds.length === 0) {
		throw new Error('No clippable tabs found');
	}

	// Show start notification
	if (showNotifications && generalSettings.showClipNotifications) {
		browser.notifications.create({
			type: 'basic',
			iconUrl: browser.runtime.getURL('icon-128.png'),
			title: 'Batch Clip Started',
			message: `Clipping ${tabIds.length} tabs...`
		});
	}

	const progress = await batchClipTabs(tabIds);

	// Show completion notification
	if (showNotifications && generalSettings.showClipNotifications) {
		const successCount = progress.completed;
		const failedCount = progress.failed;

		browser.notifications.create({
			type: 'basic',
			iconUrl: browser.runtime.getURL('icon-128.png'),
			title: 'Batch Clip Complete',
			message: `Successfully clipped ${successCount} of ${progress.total} tabs${failedCount > 0 ? `. ${failedCount} failed.` : ''}`
		});
	}

	return progress;
}
