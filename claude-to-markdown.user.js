// ==UserScript==
// @name         Claude to Markdown
// @namespace    https://github.com/Aiuanyu/GeminiChat2MD
// @version      0.12.0
// @description  Converts a Claude chat conversation into a Markdown file.
// @author       Aiuanyu
// @match        https://claude.ai/chat/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @license      MIT
// @history      0.12.0 2026-12-02 - Added local Unified Dashboard (127.0.0.1:18765) archive status detection to show exported/update state on the floating button.
// @history      0.11.0 2026-11-27 - Automatically convert Obsidian note URLs (obsidian:// and file://.../Obsidian/<vault>/...) to [[wikilinks]] outside frontmatter and code blocks.
// @history      0.10.1 2026-11-16 - Aligned h2 turn format (👤/🤖 emojis, <sup>YYYYMMDD H:MM +08:00</sup> timestamp line) and 💭 Thinking block across Claude, Claude Code, and AgyChat2MD.
// @history      0.10.0 2026-11-15 - Added per-message UTC+8 timestamps and AI model metadata in API extraction (preserving turn numbering).
// @history      0.9.2 2026-09-23 - Fixed attachment extraction in new Claude UI (supporting multiple attachments, data-cds MessageAttachmentsFile, CardLink title and bdi).
// @history      0.9.1 2026-09-21 - Demoted message headings to start from H3 (###) to prevent outline collision with turn headings (## User / ## Claude).
// @history      0.9.0 2026-09-18 - Implemented API-first extraction to support complete conversation retrieval with virtual scrolling (Rocksteady) DOM fallback.
// @history      0.8.1 2026-07-22 - Switched to unified DOM selector for turns, bypassed data-test-render-count, fixed sr-only duplicate text.
// @history      0.8 2026-07-22 - Improved title extraction, fixed missing user messages/turns, and added support for tables, blockquotes, and attachments.
// @history      0.7 2025-11-17 - Added support for hyperlinks.
// @history      0.6 2025-11-17 - Added changelog and updated feature comparison table.
// @history      0.5 2025-11-17 - Added support for parsing "Artifact" blocks.
// @history      0.4 2025-11-17 - Fixed handling of multi-part responses.
// @history      0.3 2025-11-17 - Switched to a more reliable selector for the chat title and simplified the code.
// @history      0.2 2025-11-17 - Fixed content extraction to include headings and moved the button to the bottom-right.
// @history      0.1 2025-11-17 - Initial release.
// ==/UserScript==

(function() {
    'use strict';

    const SCRIPT_VERSION = '0.12.0';
    const LOCAL_ARCHIVE_API = 'http://127.0.0.1:18765/api/archive-status';

    function addStyles() {
        if (document.getElementById('claude-to-md-styles')) return;
        const css = `
            .download-markdown-button {
                position: fixed;
                bottom: 20px;
                right: 20px;
                background-color: #1a73e8;
                color: white;
                border: none;
                border-radius: 50%;
                width: 60px;
                height: 60px;
                font-size: 20px;
                font-weight: 700;
                cursor: pointer;
                box-shadow: 0 4px 8px rgba(0,0,0,0.2);
                z-index: 10000;
                display: flex;
                align-items: center;
                justify-content: center;
                transition: background-color 0.2s, transform 0.1s;
            }
            .download-markdown-button:hover {
                background-color: #185abc;
            }
            .download-markdown-button.archive-latest {
                background-color: #15803d;
                font-size: 15px;
            }
            .download-markdown-button.archive-latest:hover {
                background-color: #166534;
            }
            .download-markdown-button.archive-update {
                background-color: #d97706;
                font-size: 15px;
            }
            .download-markdown-button.archive-update:hover {
                background-color: #b45309;
            }
        `;
        const styleSheet = document.createElement("style");
        styleSheet.id = 'claude-to-md-styles';
        styleSheet.innerText = css;
        document.head.appendChild(styleSheet);
    }

    function createButton() {
        if (document.querySelector('.download-markdown-button')) return;
        const button = document.createElement("button");
        button.innerText = "MD";
        button.title = "Download as Markdown";
        button.className = "download-markdown-button";
        button.onclick = downloadMarkdown;
        document.body.appendChild(button);
        scheduleArchiveCheck(true);
    }

    function queryLocalArchive(params) {
        return new Promise((resolve) => {
            if (typeof GM_xmlhttpRequest !== 'function') {
                resolve(null);
                return;
            }
            const qs = new URLSearchParams(params);
            GM_xmlhttpRequest({
                method: 'GET',
                url: `${LOCAL_ARCHIVE_API}?${qs.toString()}`,
                timeout: 1500,
                onload: (res) => {
                    try {
                        resolve(res.status === 200 ? JSON.parse(res.responseText) : null);
                    } catch (_) {
                        resolve(null);
                    }
                },
                onerror: () => resolve(null),
                ontimeout: () => resolve(null)
            });
        });
    }

    function applyButtonArchiveState(statusInfo) {
        const button = document.querySelector('.download-markdown-button');
        if (!button || button.style.pointerEvents === 'none') return;
        button.classList.remove('archive-latest', 'archive-update');
        if (!statusInfo || !statusInfo.exists) {
            button.innerText = 'MD';
            button.title = 'Download as Markdown';
            return;
        }
        if (statusInfo.status === 'update') {
            button.classList.add('archive-update');
            button.innerText = '↻ MD';
            button.title = `對話有更新（已存：${statusInfo.file} @ ${statusInfo.saved_time}），點擊重新匯出`;
        } else {
            button.classList.add('archive-latest');
            button.innerText = '✓ MD';
            button.title = `已匯出最新（${statusInfo.file} @ ${statusInfo.saved_time}），點擊可重新匯出`;
        }
    }

    let lastCheckedHref = '';
    let archiveCheckTimer = null;

    async function fetchChatUpdatedAt(chatId) {
        let orgId = localStorage.getItem('lastActiveOrg');
        if (!orgId) {
            try {
                const orgRes = await fetch('/api/organizations', { credentials: 'include' });
                if (orgRes.ok) {
                    const orgs = await orgRes.json();
                    if (Array.isArray(orgs) && orgs.length > 0) orgId = orgs[0].uuid;
                }
            } catch (_) {}
        }
        if (!orgId) return '';
        try {
            const convRes = await fetch(`/api/organizations/${orgId}/chat_conversations/${chatId}?tree=False`, { credentials: 'include' });
            if (convRes.ok) {
                const data = await convRes.json();
                return data && data.updated_at ? String(data.updated_at) : '';
            }
        } catch (_) {}
        return '';
    }

    async function syncArchiveBadge(refresh = false) {
        const chatId = getChatId();
        if (!chatId) {
            applyButtonArchiveState(null);
            return;
        }
        const first = await queryLocalArchive({ platform: 'claude', id: chatId, refresh: refresh ? '1' : '0' });
        if (!first || !first.archive_configured) return;
        if (!first.exists) {
            applyButtonArchiveState(first);
            return;
        }
        const updatedAt = await fetchChatUpdatedAt(chatId);
        if (updatedAt) {
            const second = await queryLocalArchive({ platform: 'claude', id: chatId, updated_at: updatedAt, refresh: refresh ? '1' : '0' });
            if (second) {
                applyButtonArchiveState(second);
                return;
            }
        }
        applyButtonArchiveState(first);
    }

    function scheduleArchiveCheck(immediate = false, refresh = false) {
        if (archiveCheckTimer) clearTimeout(archiveCheckTimer);
        archiveCheckTimer = setTimeout(() => {
            lastCheckedHref = location.href;
            syncArchiveBadge(refresh);
        }, immediate ? 400 : 1200);
    }

    function parseTitleFromAriaLabel(label) {
        if (!label) return null;
        const match = label.match(/^(.*?)\s*,\s*(rename chat|chat options|options|edit title)$/i);
        if (match && match[1].trim()) {
            return match[1].trim();
        }
        return null;
    }

    function getTitle() {
        // 1. Try chat title button element (data-testid="chat-title-button")
        const titleButton = document.querySelector('[data-testid="chat-title-button"]');
        if (titleButton) {
            const labelTitle = parseTitleFromAriaLabel(titleButton.getAttribute('aria-label'));
            if (labelTitle) return labelTitle;

            const truncateEl = titleButton.querySelector('.truncate');
            if (truncateEl && truncateEl.textContent.trim()) {
                return truncateEl.textContent.trim();
            }

            const clone = titleButton.cloneNode(true);
            clone.querySelectorAll('svg').forEach(svg => svg.remove());
            const text = clone.textContent.trim();
            if (text) return text;
        }

        // 2. Search header / nav / main elements with aria-label matching title pattern
        const headerElements = document.querySelectorAll('header [aria-label], nav [aria-label], main [aria-label]');
        for (const el of headerElements) {
            const labelTitle = parseTitleFromAriaLabel(el.getAttribute('aria-label'));
            if (labelTitle) return labelTitle;
        }

        // 3. Search anywhere in DOM for elements with aria-label matching title pattern (e.g., "[title], rename chat")
        const allAriaElements = document.querySelectorAll('[aria-label*="rename chat"], [aria-label*="chat options"], [aria-label*="options"]');
        for (const el of allAriaElements) {
            const labelTitle = parseTitleFromAriaLabel(el.getAttribute('aria-label'));
            if (labelTitle) return labelTitle;
        }

        // 4. Try document.title (clean up " - Claude", " | Claude", "Claude")
        if (document.title) {
            const cleanedTitle = document.title
                .replace(/\s*[-|]\s*Claude.*$/i, '')
                .replace(/^Claude\s*[-|]\s*/i, '')
                .trim();
            if (cleanedTitle && !/^claude(\.ai)?$/i.test(cleanedTitle)) {
                return cleanedTitle;
            }
        }

        // 5. Fallback: First user message snippet
        const firstUserMsg = document.querySelector('[data-testid="user-message"], .font-user-message');
        if (firstUserMsg) {
            const firstLine = firstUserMsg.textContent.trim().split('\n')[0].substring(0, 50).trim();
            if (firstLine) return firstLine;
        }

        return 'claude-chat';
    }

    function sanitizeFilename(title) {
        return (title || 'claude-chat').replace(/[\\/:*?"<>|]/g, '_').trim();
    }

    function parseTable(tableElement) {
        let markdown = '\n\n';
        const headerRows = tableElement.querySelectorAll('thead tr');
        if (headerRows.length > 0) {
            headerRows.forEach(row => {
                const headers = Array.from(row.querySelectorAll('th, td')).map(cell => parseNode(cell).trim());
                markdown += `| ${headers.join(' | ')} |\n`;
                markdown += `| ${headers.map(() => '---').join(' | ')} |\n`;
            });
        }

        const bodyRows = tableElement.querySelectorAll('tbody tr');
        bodyRows.forEach(row => {
            const cells = Array.from(row.querySelectorAll('td')).map(cell => parseNode(cell).trim().replace(/\|/g, '\\|'));
            markdown += `| ${cells.join(' | ')} |\n`;
        });

        if (headerRows.length === 0 && bodyRows.length === 0) {
            const allRows = tableElement.querySelectorAll('tr');
            allRows.forEach((row, i) => {
                const cells = Array.from(row.querySelectorAll('th, td')).map(cell => parseNode(cell).trim().replace(/\|/g, '\\|'));
                markdown += `| ${cells.join(' | ')} |\n`;
                if (i === 0) {
                    markdown += `| ${cells.map(() => '---').join(' | ')} |\n`;
                }
            });
        }

        return markdown + '\n\n';
    }

    function parseNode(node, listLevel = 0) {
        if (node.nodeType === Node.TEXT_NODE) {
            return node.textContent;
        }

        if (node.nodeType !== Node.ELEMENT_NODE) {
            return '';
        }

        if (node.classList && node.classList.contains('sr-only')) {
            return '';
        }

        if (node.tagName.toLowerCase() === 'details') {
            const summary = node.querySelector('summary');
            const summaryText = summary ? summary.textContent.trim() : 'Details';
            let contentText = '';
            Array.from(node.children).forEach(child => {
                if (child.tagName.toLowerCase() !== 'summary') {
                    contentText += parseNode(child, listLevel) + '\n';
                }
            });
            return `\n\n<details><summary>${summaryText}</summary>\n\n${contentText.trim()}\n\n</details>\n\n`;
        }

        let childMarkdown = '';
        node.childNodes.forEach(child => {
            childMarkdown += parseNode(child, listLevel);
        });

        switch (node.tagName.toLowerCase()) {
            case 'p':
                return `\n\n${childMarkdown.trim()}`;
            case 'h1':
                return `\n\n# ${childMarkdown.trim()}\n\n`;
            case 'h2':
                return `\n\n## ${childMarkdown.trim()}\n\n`;
            case 'h3':
                return `\n\n### ${childMarkdown.trim()}\n\n`;
            case 'h4':
                return `\n\n#### ${childMarkdown.trim()}\n\n`;
            case 'h5':
                return `\n\n##### ${childMarkdown.trim()}\n\n`;
            case 'h6':
                return `\n\n###### ${childMarkdown.trim()}\n\n`;
            case 'strong':
            case 'b':
                return `**${childMarkdown}**`;
            case 'em':
            case 'i':
                return `*${childMarkdown}*`;
            case 'del':
            case 's':
            case 'strike':
                return `~~${childMarkdown}~~`;
            case 'blockquote':
                const quoteLines = childMarkdown.trim().split('\n').map(line => `> ${line}`);
                return `\n\n${quoteLines.join('\n')}\n\n`;
            case 'hr':
                return '\n\n---\n\n';
            case 'br':
                return '\n';
            case 'ul':
            case 'ol':
                let listContent = '';
                const indent = '    '.repeat(listLevel);
                Array.from(node.children).forEach((li, i) => {
                    const marker = node.tagName.toLowerCase() === 'ul' ? '*' : `${i + 1}.`;
                    let liText = '';
                    let nestedList = '';
                    li.childNodes.forEach(liChild => {
                        if (liChild.nodeType === Node.ELEMENT_NODE && ['ul', 'ol'].includes(liChild.tagName.toLowerCase())) {
                            nestedList += parseNode(liChild, listLevel + 1);
                        } else {
                            liText += parseNode(liChild, listLevel);
                        }
                    });
                    liText = liText.replace(/^\s*\n|\n\s*$/g, '');
                    listContent += `\n${indent}${marker} ${liText}${nestedList}`;
                });
                return listContent;
            case 'li':
                return childMarkdown;
            case 'code':
                return node.closest('pre') ? childMarkdown : `\`${childMarkdown}\``;
            case 'pre':
                const langElement = node.querySelector('.text-text-500.font-small, [class*="language-"]');
                let lang = langElement ? langElement.textContent.trim() : '';
                if (!lang) {
                    const codeEl = node.querySelector('code');
                    if (codeEl && codeEl.className) {
                        const match = codeEl.className.match(/language-(\w+)/);
                        if (match) lang = match[1];
                    }
                }
                const codeNode = node.querySelector('code');
                const codeText = codeNode ? codeNode.textContent : node.textContent;
                return `\n\n\`\`\`${lang}\n${codeText.trim()}\n\`\`\`\n\n`;
            case 'table':
                return parseTable(node);
            case 'a':
                return `[${childMarkdown}](${node.href})`;
            default:
                return childMarkdown;
        }
    }

    function parseArtifactBlock(node) {
        const titleElement = node.querySelector('.leading-tight.text-sm.line-clamp-1');
        const previewElement = node.querySelector('.whitespace-pre-wrap.text-\\[0\\.3rem\\]');

        let markdown = '\n\n';
        if (titleElement) {
            markdown += `> **_${titleElement.textContent.trim()}_**\n>\n`;
        }
        if (previewElement) {
            const previewText = previewElement.textContent.trim().replace(/\n/g, '\n> ');
            markdown += `> ${previewText}\n\n`;
        }
        return markdown;
    }

    function parseUserTurn(turnNode) {
        let result = '';

        // Extract attachment filenames if present
        const attachmentTiles = turnNode.querySelectorAll('[data-cds="MessageAttachmentsFile"], [data-testid="file-thumbnail"], [aria-label*="attachment"], .bg-bg-300 .truncate, .bg-bg-300');
        const attachments = [];
        attachmentTiles.forEach(att => {
            if (att.querySelector('[data-testid="user-message"]')) return;

            // 1. Try CardLink title or child element with title
            const linkWithTitle = att.querySelector('[data-cds="CardLink"][title], [title]');
            let fileName = linkWithTitle ? linkWithTitle.getAttribute('title').trim() : '';

            // 2. Try <bdi> or h3 tag
            if (!fileName) {
                const bdi = att.querySelector('bdi, h3');
                if (bdi) fileName = bdi.textContent.trim();
            }

            // 3. Try aria-label (e.g. "chat-history.md, md, 287 lines")
            if (!fileName) {
                const ariaLabel = att.getAttribute('aria-label') || (att.querySelector('[aria-label]')?.getAttribute('aria-label'));
                if (ariaLabel && !ariaLabel.toLowerCase().includes('message')) {
                    fileName = ariaLabel.split(',')[0].trim();
                }
            }

            // 4. Fallback: text content before line count or badge
            if (!fileName) {
                const text = att.textContent.trim();
                if (text && text.length < 100 && !att.querySelector('p')) {
                    fileName = text.split('\n')[0].trim();
                }
            }

            if (fileName && fileName.length < 150 && !attachments.includes(fileName)) {
                attachments.push(fileName);
            }
        });

        if (attachments.length > 0) {
            result += `> **Attachments:** ${attachments.map(a => `\`${a}\``).join(', ')}\n\n`;
        }

        const userMsg = turnNode.querySelector('[data-testid="user-message"], .font-user-message') || turnNode;
        const msgText = parseNode(userMsg).trim();
        if (msgText) {
            result += msgText;
        }

        return result.trim();
    }

    function parseClaudeTurn(turnNode) {
        let claudeText = '';
        const responseContainer = turnNode.classList.contains('font-claude-response') ? turnNode : turnNode.querySelector('.font-claude-response');
        const target = responseContainer || turnNode;

        if (target.children && target.children.length > 0) {
            Array.from(target.children).forEach(child => {
                if (child.querySelector('.artifact-block-cell') || child.classList.contains('artifact-block-cell')) {
                    claudeText += parseArtifactBlock(child).trim() + '\n\n';
                } else {
                    const parsed = parseNode(child).trim();
                    if (parsed) {
                        claudeText += parsed + '\n\n';
                    }
                }
            });
        } else {
            claudeText += parseNode(target).trim();
        }

        return claudeText.trim();
    }

    function getChatId() {
        const match = window.location.pathname.match(/\/chat\/([0-9a-f-]{36})/i);
        return match ? match[1] : null;
    }

    async function fetchConversationFromAPI(chatId) {
        let orgId = localStorage.getItem('lastActiveOrg');
        if (!orgId) {
            try {
                const orgRes = await fetch('/api/organizations', { credentials: 'include' });
                if (orgRes.ok) {
                    const orgs = await orgRes.json();
                    if (Array.isArray(orgs) && orgs.length > 0) {
                        orgId = orgs[0].uuid;
                    }
                }
            } catch (e) {
                console.warn("[Claude to Markdown] Failed to fetch organizations:", e);
            }
        }
        if (!orgId) return null;

        try {
            const convRes = await fetch(`/api/organizations/${orgId}/chat_conversations/${chatId}?tree=True`, { credentials: 'include' });
            if (convRes.ok) {
                return await convRes.json();
            }
        } catch (e) {
            console.warn("[Claude to Markdown] Failed to fetch conversation API:", e);
        }
        return null;
    }

    function demoteHeadings(text, targetMinLevel = 3) {
        if (!text || typeof text !== 'string') return text;

        // Split by code blocks (``` or ~~~) to protect code comments from being modified
        const codeBlockRegex = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
        const parts = text.split(codeBlockRegex);

        // First pass: find the minimum heading level among non-code parts
        let minLevel = 7;
        for (let i = 0; i < parts.length; i += 2) {
            const matches = parts[i].match(/^(#{1,6})\s+/gm);
            if (matches) {
                for (const m of matches) {
                    const level = m.trim().length;
                    if (level < minLevel) {
                        minLevel = level;
                    }
                }
            }
        }

        // If no headings found, or minimum level is already >= targetMinLevel (3)
        if (minLevel >= 7 || minLevel >= targetMinLevel) {
            return text;
        }

        const shift = targetMinLevel - minLevel;

        // Second pass: shift headings in non-code parts
        for (let i = 0; i < parts.length; i += 2) {
            parts[i] = parts[i].replace(/^(#{1,6})(\s+.*)$/gm, (match, hashes, rest) => {
                const newLevel = Math.min(6, hashes.length + shift);
                return '#'.repeat(newLevel) + rest;
            });
        }

        return parts.join('');
    }

    function formatUtc8Timestamp(input) {
        if (!input) return '';
        const date = input instanceof Date ? input : new Date(input);
        if (Number.isNaN(date.getTime())) {
            return typeof input === 'string' ? input.trim() : '';
        }
        const utc8 = new Date(date.getTime() + 8 * 60 * 60 * 1000);
        const pad = (n) => String(n).padStart(2, '0');
        const yyyy = utc8.getUTCFullYear();
        const mm = pad(utc8.getUTCMonth() + 1);
        const dd = pad(utc8.getUTCDate());
        const hh = pad(utc8.getUTCHours());
        const mi = pad(utc8.getUTCMinutes());
        const ss = pad(utc8.getUTCSeconds());
        return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss} +08:00`;
    }

    function formatSupUtc8Timestamp(input) {
        if (!input) return '';
        const date = input instanceof Date ? input : new Date(input);
        if (Number.isNaN(date.getTime())) {
            return typeof input === 'string' ? input.trim() : '';
        }
        const utc8 = new Date(date.getTime() + 8 * 60 * 60 * 1000);
        const pad = (n) => String(n).padStart(2, '0');
        const yyyy = utc8.getUTCFullYear();
        const mm = pad(utc8.getUTCMonth() + 1);
        const dd = pad(utc8.getUTCDate());
        const h = utc8.getUTCHours();
        const mi = pad(utc8.getUTCMinutes());
        return `${yyyy}${mm}${dd} ${h}:${mi} +08:00`;
    }

    function extractMessageModel(msg, conversationModel) {
        const candidates = [
            msg && msg.model,
            msg && msg.metadata && msg.metadata.model,
            conversationModel
        ];
        for (const candidate of candidates) {
            if (typeof candidate === 'string' && candidate.trim()) {
                return candidate.trim();
            }
        }
        return '';
    }

    function formatAPIConversation(data) {
        const title = (data.name && data.name.trim()) ? data.name.trim() : getTitle();
        const escapedTitle = title.replace(/"/g, '\\"');
        const conversationModel = (typeof data.model === 'string' && data.model.trim()) ? data.model.trim() : '';
        const convCreatedAt = formatUtc8Timestamp(data.created_at);
        const convUpdatedAt = formatUtc8Timestamp(data.updated_at);
        const exportedAt = formatUtc8Timestamp(new Date());

        let frontmatter = `---
parser: "Claude to Markdown v${SCRIPT_VERSION}"
title: "${escapedTitle}"
url: "${window.location.href}"
`;
        if (conversationModel) {
            frontmatter += `model: "${conversationModel.replace(/"/g, '\\"')}"\n`;
        }
        if (convCreatedAt) {
            frontmatter += `created_at: "${convCreatedAt}"\n`;
        }
        if (convUpdatedAt) {
            frontmatter += `updated_at: "${convUpdatedAt}"\n`;
        }
        frontmatter += `exported_at: "${exportedAt}"
tags:
  - Claude
---

# ${title}

`;

        let markdown = frontmatter;

        let userCount = 0;
        let claudeCount = 0;

        const messages = Array.isArray(data.chat_messages) ? data.chat_messages : [];
        messages.forEach(msg => {
            const isUser = msg.sender === 'human';
            let body = '';

            // Handle attachments & uploaded files from all potential API fields
            const fileNames = [];
            const collectFileName = (obj) => {
                if (!obj) return;
                const name = obj.file_name || obj.name || obj.title || (obj.source && obj.source.media_type ? 'file' : null);
                if (name && !fileNames.includes(name)) fileNames.push(name);
            };
            if (Array.isArray(msg.attachments)) msg.attachments.forEach(collectFileName);
            if (Array.isArray(msg.files)) msg.files.forEach(collectFileName);
            if (Array.isArray(msg.content)) {
                msg.content.forEach(block => {
                    if (block && typeof block === 'object' && (block.type === 'document' || block.type === 'file')) {
                        collectFileName(block);
                    }
                });
            }
            if (fileNames.length > 0) {
                body += `> **Attachments:** ${fileNames.map(f => `\`${f}\``).join(', ')}\n\n`;
            }

            // Handle content blocks or plain text
            if (Array.isArray(msg.content)) {
                msg.content.forEach(block => {
                    if (typeof block === 'string') {
                        body += block.trim() + '\n\n';
                    } else if (block && typeof block === 'object') {
                        if (block.type === 'text' && block.text) {
                            body += block.text.trim() + '\n\n';
                        } else if (block.type === 'thinking' && block.thinking) {
                            body += `<details>\n<summary>💭 Thinking</summary>\n\n${block.thinking.trim()}\n\n</details>\n\n`;
                        } else if (block.type === 'tool_use') {
                            const name = block.name || 'tool';
                            const input = block.input || {};
                            if (input.content) {
                                body += `\`\`\`${input.language || ''}\n${input.content.trim()}\n\`\`\`\n\n`;
                            } else {
                                body += `> **Tool (${name}):**\n\`\`\`json\n${JSON.stringify(input, null, 2)}\n\`\`\`\n\n`;
                            }
                        }
                    }
                });
            } else if (typeof msg.content === 'string' && msg.content.trim()) {
                body += msg.content.trim() + '\n\n';
            } else if (typeof msg.text === 'string' && msg.text.trim()) {
                body += msg.text.trim() + '\n\n';
            }

            const cleanBody = demoteHeadings(body.trim());
            const msgSupTs = formatSupUtc8Timestamp(msg.created_at || msg.updated_at);
            const supLine = msgSupTs ? `\n<sup>${msgSupTs}</sup>` : '';
            if (isUser) {
                userCount++;
                markdown += `## 👤 User ${userCount}${supLine}\n\n${cleanBody}\n\n`;
            } else {
                claudeCount++;
                const msgModel = extractMessageModel(msg, conversationModel);
                const modelMeta = msgModel ? ` (${msgModel})` : '';
                markdown += `## 🤖 Claude ${claudeCount}${modelMeta}${supLine}\n\n${cleanBody}\n\n`;
            }
        });

        return {
            title,
            content: markdown.replace(/\n{3,}/g, '\n\n').trim()
        };
    }

    function extractContentFromDOM() {
        const title = getTitle();
        const escapedTitle = title.replace(/"/g, '\\"');
        const exportedAt = formatUtc8Timestamp(new Date());

        let markdown = `---
parser: "Claude to Markdown v${SCRIPT_VERSION}"
title: "${escapedTitle}"
url: "${window.location.href}"
exported_at: "${exportedAt}"
tags:
  - Claude
---

# ${title}

`;

        // Gather all turn containers or message nodes in DOM order
        const allElements = Array.from(document.querySelectorAll(`
            [data-testid="user-message"], 
            .font-user-message, 
            [data-user-message-bubble="true"], 
            .cds-user-message-body,
            .font-claude-response
        `));

        // Filter out elements that are inside other matched elements (keep only top-level ones)
        const topElements = allElements.filter((el, idx) => {
            return !allElements.some((other, oIdx) => oIdx !== idx && other.contains(el));
        });

        let userCount = 0;
        let claudeCount = 0;

        topElements.forEach(el => {
            const isClaude = el.matches('.font-claude-response') || el.closest('.font-claude-response');
            
            if (isClaude) {
                claudeCount++;
                const turnContent = demoteHeadings(parseClaudeTurn(el));
                markdown += `## 🤖 Claude ${claudeCount}\n\n${turnContent}\n\n`;
            } else {
                userCount++;
                // Find the outermost container that represents this turn to parse attachments correctly
                const wrapper = el.closest('[data-testid="transcript-row"]') || el.closest('[data-test-render-count]') || el.closest('.group\\/message-row') || el.closest('.group') || el;
                const turnContent = demoteHeadings(parseUserTurn(wrapper));
                markdown += `## 👤 User ${userCount}\n\n${turnContent}\n\n`;
            }
        });

        if (userCount === 0 && claudeCount === 0) {
            console.error("Chat content not found.");
            return "Error: Could not find chat content.";
        }

        return markdown.replace(/\n{3,}/g, '\n\n').trim();
    }

    function obsUrlToWikilink(rawUrl, label = null) {
        if (!rawUrl || (!rawUrl.startsWith('file://') && !rawUrl.startsWith('obsidian://'))) {
            return null;
        }

        let rel = '';
        let frag = '';

        if (rawUrl.startsWith('file://')) {
            let parsed;
            try {
                parsed = new URL(rawUrl);
            } catch {
                return null;
            }
            if (parsed.hostname && parsed.hostname !== 'localhost') return null;
            let decodedPath;
            try {
                decodedPath = decodeURIComponent(parsed.pathname || '');
            } catch {
                return null;
            }
            if (!decodedPath || decodedPath.endsWith('/')) return null;
            const vaultMatch = decodedPath.match(/\/obsidian\/[^/]+\/(.+)$/i);
            if (!vaultMatch) return null;
            rel = vaultMatch[1].replace(/^\/+/, '');
            if (!rel || rel.startsWith('.obsidian/')) return null;
            if (parsed.hash && parsed.hash.length > 1) {
                try {
                    frag = decodeURIComponent(parsed.hash.slice(1));
                } catch {
                    frag = parsed.hash.slice(1);
                }
            }
        } else {
            const rest = rawUrl.slice('obsidian://'.length);
            const hashIdx = rest.indexOf('#');
            const beforeHash = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest;
            const rawFrag = hashIdx >= 0 ? rest.slice(hashIdx + 1) : '';
            const qIdx = beforeHash.indexOf('?');
            if (qIdx < 0) return null;
            const action = beforeHash.slice(0, qIdx).replace(/^\/+|\/+$/g, '').toLowerCase();
            if (action !== 'open' && action !== 'adv-uri') return null;
            const params = new URLSearchParams(beforeHash.slice(qIdx + 1));
            const fileParam = params.get('file') || params.get('filepath') || '';
            rel = fileParam.replace(/^\/+|\/+$/g, '');
            if (!rel || rel.startsWith('.obsidian/')) return null;
            if (rawFrag) {
                try {
                    frag = decodeURIComponent(rawFrag);
                } catch {
                    frag = rawFrag;
                }
            }
        }

        const target = rel.toLowerCase().endsWith('.md') ? rel.slice(0, -3) : rel;
        const fragPart = (frag && !/^L\d+(?:-L?\d+)?$/.test(frag)) ? `#${frag}` : '';
        if (label === null) return `[[${target}${fragPart}]]`;

        const cleanLabel = label.trim();
        if (!cleanLabel) return `[[${target}${fragPart}]]`;

        const fileName = rel.split('/').pop() || rel;
        const dotIdx = fileName.lastIndexOf('.');
        const stem = (dotIdx > 0 && fileName.toLowerCase().endsWith('.md')) ? fileName.slice(0, dotIdx) : fileName;
        if (cleanLabel === fileName || cleanLabel === stem || cleanLabel === rel || cleanLabel === target) {
            return `[[${target}${fragPart}]]`;
        }
        return `[[${target}${fragPart}|${cleanLabel}]]`;
    }

    function convertObsidianLinksInParagraph(para) {
        if (!para.includes('file://') && !para.includes('obsidian://')) return para;
        const scanRe = /\\[^\n]|(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)|\[([^\[\]\n]*)\]\((?:<([^>\n]+)>|((?:[^()\s\n]|\([^()\s\n]*\))+))\)|<((?:file|obsidian):\/\/[^\s<>]+)>|((?:file|obsidian):\/\/[^\s<>\[\]()]+)/g;
        const trailingPunctRe = /[.,;:!?。，、；：）」』】]+$/;
        return para.replace(scanRe, (full, codeTicks, _codeBody, mdLabel, angleLink, plainLink, autoUrl, bareUrl) => {
            if (codeTicks !== undefined) return full;
            if (mdLabel !== undefined) {
                const url = angleLink !== undefined ? angleLink : plainLink;
                const converted = obsUrlToWikilink(url, mdLabel);
                return converted !== null ? converted : full;
            }
            if (autoUrl !== undefined) {
                const converted = obsUrlToWikilink(autoUrl);
                return converted !== null ? converted : full;
            }
            if (bareUrl !== undefined) {
                const punctMatch = bareUrl.match(trailingPunctRe);
                const suffix = punctMatch ? punctMatch[0] : '';
                const stripped = suffix ? bareUrl.slice(0, -suffix.length) : bareUrl;
                const converted = obsUrlToWikilink(stripped);
                return converted !== null ? (converted + suffix) : full;
            }
            return full;
        });
    }

    function convertObsidianLinks(markdown) {
        if (!markdown || (!markdown.includes('file://') && !markdown.includes('obsidian://'))) {
            return markdown;
        }
        let prefix = '';
        let body = markdown;
        const fmMatch = markdown.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
        if (fmMatch) {
            prefix = fmMatch[0];
            body = markdown.slice(prefix.length);
        }

        const lines = body.split(/(\r?\n)/);
        const out = [];
        let plainBuf = [];
        let fenceChar = '';
        let fenceLen = 0;

        const flushPlain = () => {
            if (plainBuf.length === 0) return;
            const chunk = plainBuf.join('');
            plainBuf = [];
            const parts = chunk.split(/(\n[ \t]*\n)/);
            for (let i = 0; i < parts.length; i++) {
                out.push(i % 2 === 0 && parts[i] ? convertObsidianLinksInParagraph(parts[i]) : parts[i]);
            }
        };

        for (let i = 0; i < lines.length; i += 2) {
            const lineBody = lines[i];
            const nl = lines[i + 1] || '';
            const fullLine = lineBody + nl;
            if (fenceChar) {
                out.push(fullLine);
                const stripped = lineBody.replace(/^[ \t]+/, '');
                const indent = lineBody.length - stripped.length;
                const trimmed = stripped.replace(/[ \t]+$/, '');
                if (indent <= 3 && trimmed.length >= fenceLen && [...trimmed].every(c => c === fenceChar)) {
                    fenceChar = '';
                    fenceLen = 0;
                }
                continue;
            }
            const fenceMatch = lineBody.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/);
            if (fenceMatch) {
                const fence = fenceMatch[1];
                const info = fenceMatch[2];
                if (!(fence[0] === '`' && info.includes('`'))) {
                    flushPlain();
                    fenceChar = fence[0];
                    fenceLen = fence.length;
                    out.push(fullLine);
                    continue;
                }
            }
            plainBuf.push(fullLine);
        }
        flushPlain();
        return prefix + out.join('');
    }

    async function downloadMarkdown() {
        const button = document.querySelector('.download-markdown-button');
        const originalText = button ? button.innerText : 'MD';
        if (button) {
            button.innerText = '⏳';
            button.style.pointerEvents = 'none';
        }

        try {
            let title = getTitle();
            let markdownContent = '';

            const chatId = getChatId();
            if (chatId) {
                const apiData = await fetchConversationFromAPI(chatId);
                if (apiData && Array.isArray(apiData.chat_messages) && apiData.chat_messages.length > 0) {
                    const parsed = formatAPIConversation(apiData);
                    title = parsed.title;
                    markdownContent = parsed.content;
                }
            }

            // Fallback to DOM extraction if API data was not retrieved
            if (!markdownContent) {
                markdownContent = extractContentFromDOM();
            }
            markdownContent = convertObsidianLinks(markdownContent);

            const blob = new Blob([markdownContent], { type: 'text/markdown;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${sanitizeFilename(title)}.md`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (err) {
            console.error("[Claude to Markdown] Download failed:", err);
            alert("匯出 Markdown 失敗，請開啟 Console 檢視錯誤。");
        } finally {
            if (button) {
                button.innerText = originalText;
                button.style.pointerEvents = 'auto';
            }
            setTimeout(() => syncArchiveBadge(true), 2500);
        }
    }

    setInterval(() => {
        if (location.href !== lastCheckedHref) {
            scheduleArchiveCheck(true);
        }
    }, 2000);

    // Run the script
    const observer = new MutationObserver((mutations, obs) => {
        const readySelector = '[data-testid="user-message"], .font-user-message, .font-claude-response, [data-testid="transcript-sizer"], [role="feed"]';
        if (document.querySelector(readySelector)) {
            addStyles();
            createButton();
        }
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true
    });

    // Check immediately on load
    window.addEventListener('load', () => {
        addStyles();
        createButton();
    });

})();
