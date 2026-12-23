// ==UserScript==
// @name         Muse Thread to Markdown
// @namespace    https://github.com/Aiuanyu/GeminiChat2MD
// @version      0.4.0
// @description  Converts a Muse (muse.ai) thread conversation into a Markdown file.
// @author       Aiuanyu
// @match        https://muse.ai/thread/*
// @match        https://muse.ai/*
// @grant        none
// @license      MIT
// @history      0.4.0 2026-12-23 - Extracted interactive choice/menu buttons inside assistant message bubbles as blockquote option lists.
// @history      0.3.1 2026-12-23 - Improved history auto-loading patience (4000ms wait per round, 4 idle rounds, up to 60 rounds) and added scroll nudge between idle rounds so IntersectionObserver re-triggers reliably.
// @history      0.3.0 2026-12-23 - Extracted exact timestamps from assistant UUIDv7 data-message-id attributes; added frontmatter created_at/updated_at and per-message <sup>YYYYMMDD H:MM +08:00</sup> timestamps matching Claude/Gemini conventions.
// @history      0.2.0 2026-12-23 - Added auto-pagination scroll-to-top phase to load older lazy-loaded thread history before capturing DOM; added rAF settle wait during virtualized sweep and live progress text.
// @history      0.1.0 2026-12-23 - Initial release supporting Muse thread conversations (/thread/UUID), virtualized message auto-scroll collection with sr-only surrogate fallback, date separator headings, SPA route detection, and Markdown formatting conversion.
// ==/UserScript==

(function() {
    'use strict';

    const SCRIPT_VERSION = '0.4.0';
    const BUTTON_ID = 'muse-thread-md-export-btn';
    const STYLE_ID = 'muse-thread-md-style';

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

    function extractTimestampFromMessageId(id) {
        if (!id || typeof id !== 'string') return null;
        const match = id.match(/([0-9a-f]{8})-([0-9a-f]{4})-(7[0-9a-f]{3})-/i);
        if (!match) return null;
        const ms = parseInt(match[1] + match[2], 16);
        if (!Number.isFinite(ms) || ms <= 0) return null;
        const date = new Date(ms);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    function isMuseThreadPage() {
        return /^\/thread\/[^/]+/i.test(window.location.pathname) || !!document.querySelector('[role="log"] [data-message-item="true"]');
    }

    function getThreadId() {
        const pathMatch = window.location.pathname.match(/^\/thread\/([0-9a-f-]+)/i);
        if (pathMatch) return pathMatch[1];

        const msgEl = document.querySelector('[data-message-item="true"][data-hatch-link-entry-point]');
        if (msgEl) {
            try {
                const entry = JSON.parse(msgEl.getAttribute('data-hatch-link-entry-point') || '{}');
                if (entry.thread_id) return String(entry.thread_id);
            } catch (_) {
                // Ignore malformed JSON metadata
            }
        }
        return '';
    }

    function cleanTitle(rawTitle) {
        if (!rawTitle || typeof rawTitle !== 'string') return '';
        return rawTitle
            .replace(/^(?:聊天室|Chat)\s*[—–-]\s*/i, '')
            .replace(/\s*[—–|-]\s*Muse(?:\.ai)?\s*$/i, '')
            .trim();
    }

    function getTitle() {
        // 1. Thread switcher button in header (first non-sr-only text span)
        const switcher = document.querySelector('[data-testid="hatch-chat-switcher-trigger"]');
        if (switcher) {
            const spans = switcher.querySelectorAll('span:not(.sr-only)');
            for (const span of spans) {
                const text = (span.textContent || '').trim();
                if (text) return cleanTitle(text);
            }
        }

        // 2. Document title fallback (e.g. "聊天室 — <title>")
        if (document.title) {
            const cleaned = cleanTitle(document.title);
            if (cleaned) return cleaned;
        }

        // 3. Thread ID fallback
        const threadId = getThreadId();
        return threadId ? `muse-thread-${threadId.slice(0, 8)}` : 'muse-thread';
    }

    function sanitizeFilename(title) {
        const cleaned = cleanTitle(title);
        return (cleaned || 'muse-thread')
            .replace(/[\\/:*?"<>|]/g, '_')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120);
    }

    function addStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const css = `
            #${BUTTON_ID} {
                position: fixed;
                bottom: 20px;
                right: 20px;
                background-color: #18181b;
                color: #ffffff;
                border: 1px solid rgba(255, 255, 255, 0.16);
                border-radius: 28px;
                min-width: 56px;
                height: 56px;
                padding: 0 16px;
                font-size: 15px;
                font-weight: 600;
                cursor: pointer;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
                z-index: 10000;
                display: flex;
                align-items: center;
                justify-content: center;
                transition: background-color 0.2s ease, transform 0.1s ease, opacity 0.2s ease;
                white-space: nowrap;
                user-select: none;
            }
            #${BUTTON_ID}:hover {
                background-color: #27272a;
                box-shadow: 0 6px 16px rgba(0, 0, 0, 0.35);
            }
            #${BUTTON_ID}:active {
                transform: scale(0.96);
            }
            #${BUTTON_ID}:disabled {
                opacity: 0.8;
                cursor: wait;
            }
        `;
        const styleSheet = document.createElement('style');
        styleSheet.id = STYLE_ID;
        styleSheet.textContent = css;
        document.head.appendChild(styleSheet);
    }

    function createButton() {
        if (document.getElementById(BUTTON_ID)) return;
        const button = document.createElement('button');
        button.id = BUTTON_ID;
        button.type = 'button';
        button.textContent = 'MD';
        button.title = '匯出 Muse 對話為 Markdown';
        button.onclick = () => handleExport(button);
        document.body.appendChild(button);
    }

    function removeButton() {
        const button = document.getElementById(BUTTON_ID);
        if (button) button.remove();
    }

    function normalizeSpacing(text) {
        if (!text) return '';
        return text
            .replace(/\r\n/g, '\n')
            .replace(/\u00a0/g, ' ')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function demoteHeadings(markdown) {
        if (!markdown) return '';
        const lines = markdown.split('\n');
        let inCodeBlock = false;
        let minLevel = 7;

        for (const line of lines) {
            if (/^```/.test(line.trim())) {
                inCodeBlock = !inCodeBlock;
                continue;
            }
            if (inCodeBlock) continue;
            const match = line.match(/^(#{1,6})\s+/);
            if (match) {
                minLevel = Math.min(minLevel, match[1].length);
            }
        }

        if (minLevel >= 4 || minLevel === 7) return markdown;
        const shift = 4 - minLevel;
        inCodeBlock = false;

        return lines.map((line) => {
            if (/^```/.test(line.trim())) {
                inCodeBlock = !inCodeBlock;
                return line;
            }
            if (inCodeBlock) return line;
            const match = line.match(/^(#{1,6})(\s+.*)$/);
            if (!match) return line;
            const newLevel = Math.min(6, match[1].length + shift);
            return '#'.repeat(newLevel) + match[2];
        }).join('\n');
    }

    function parseTable(tableEl) {
        const rows = Array.from(tableEl.querySelectorAll('tr'));
        if (rows.length === 0) return '';

        const matrix = rows.map((tr) =>
            Array.from(tr.querySelectorAll('th, td')).map((cell) => {
                const raw = parseInlineChildren(cell).replace(/\n+/g, '<br>').replace(/\|/g, '\\|').trim();
                return raw;
            })
        );

        const colCount = Math.max(...matrix.map((r) => r.length), 0);
        if (colCount === 0) return '';

        const normalizeRow = (row) => {
            const padded = [...row];
            while (padded.length < colCount) padded.push('');
            return `| ${padded.join(' | ')} |`;
        };

        const header = normalizeRow(matrix[0]);
        const divider = `| ${Array(colCount).fill('---').join(' | ')} |`;
        const body = matrix.slice(1).map(normalizeRow);
        return `\n\n${[header, divider, ...body].join('\n')}\n\n`;
    }

    function parseList(listEl, depth = 0) {
        const isOrdered = listEl.tagName === 'OL';
        const indent = '    '.repeat(depth);
        let index = 1;
        let out = '';

        for (const child of Array.from(listEl.children)) {
            if (child.tagName !== 'LI') continue;
            const marker = isOrdered ? `${index++}. ` : '- ';
            const parts = [];
            let nested = '';

            for (const liChild of Array.from(child.childNodes)) {
                if (liChild.nodeType === 1 && (liChild.tagName === 'UL' || liChild.tagName === 'OL')) {
                    nested += '\n' + parseList(liChild, depth + 1);
                } else {
                    parts.push(parseNode(liChild, depth));
                }
            }

            const itemText = parts.join('').replace(/^\n+|\n+$/g, '').replace(/\n{2,}/g, '\n' + indent + '    ');
            out += `${indent}${marker}${itemText}${nested}\n`;
        }

        return depth === 0 ? `\n${out}\n` : out.replace(/\n$/, '');
    }

    function parseInlineChildren(el) {
        let out = '';
        for (const child of Array.from(el.childNodes)) {
            out += parseNode(child);
        }
        return out;
    }

    function shouldSkipElement(el) {
        if (!el || el.nodeType !== 1) return false;
        if (el.getAttribute('data-copy-exclude') === 'true') return true;
        if (el.getAttribute('data-message-accessibility-surrogate') === 'true') return true;
        if (el.classList && el.classList.contains('sr-only')) return true;
        const tag = el.tagName;
        if (tag === 'BUTTON' || tag === 'SVG' || tag === 'PATH' || tag === 'SCRIPT' || tag === 'STYLE') return true;
        return false;
    }

    function parseNode(node, depth = 0) {
        if (!node) return '';
        if (node.nodeType === 3) {
            return node.textContent || '';
        }
        if (node.nodeType !== 1) return '';
        if (shouldSkipElement(node)) return '';

        const tag = node.tagName;

        if (tag === 'BR') return '\n';

        if (tag === 'PRE') {
            const codeEl = node.querySelector('code');
            let lang = '';
            if (codeEl && codeEl.className) {
                const match = String(codeEl.className).match(/language-([\w+-]+)/i);
                if (match) lang = match[1];
            }
            const rawCode = (codeEl ? codeEl.textContent : node.textContent) || '';
            const cleanedCode = rawCode.replace(/\n$/, '');
            const fence = cleanedCode.includes('```') ? '````' : '```';
            return `\n\n${fence}${lang}\n${cleanedCode}\n${fence}\n\n`;
        }

        if (tag === 'CODE') {
            const text = node.textContent || '';
            if (text.includes('`')) {
                return `\`\` ${text} \`\``;
            }
            return `\`${text}\``;
        }

        if (tag === 'A') {
            const href = node.getAttribute('href') || '';
            const text = parseInlineChildren(node).trim() || href;
            if (!href) return text;
            return `[${text}](${href})`;
        }

        if (tag === 'IMG') {
            const src = node.getAttribute('src') || '';
            const alt = node.getAttribute('alt') || 'image';
            if (!src) return '';
            return `![${alt}](${src})`;
        }

        if (tag === 'STRONG' || tag === 'B') {
            const inner = parseInlineChildren(node);
            if (!inner.trim()) return inner;
            return `**${inner}**`;
        }

        if (tag === 'EM' || tag === 'I') {
            const inner = parseInlineChildren(node);
            if (!inner.trim()) return inner;
            return `*${inner}*`;
        }

        if (tag === 'DEL' || tag === 'S') {
            const inner = parseInlineChildren(node);
            if (!inner.trim()) return inner;
            return `~~${inner}~~`;
        }

        if (/^H[1-6]$/.test(tag)) {
            const level = Number(tag[1]);
            const inner = parseInlineChildren(node).trim();
            return `\n\n${'#'.repeat(level)} ${inner}\n\n`;
        }

        if (tag === 'BLOCKQUOTE') {
            const inner = normalizeSpacing(parseInlineChildren(node));
            if (!inner) return '';
            return `\n\n${inner.split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
        }

        if (tag === 'UL' || tag === 'OL') {
            return parseList(node, depth);
        }

        if (tag === 'TABLE') {
            return parseTable(node);
        }

        if (tag === 'HR') {
            return '\n\n---\n\n';
        }

        if (tag === 'P') {
            const inner = parseInlineChildren(node).trim();
            if (!inner) return '';
            return `\n\n${inner}\n\n`;
        }

        if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') {
            const inner = parseInlineChildren(node);
            if (!inner.trim()) return '';
            return inner.startsWith('\n') || inner.endsWith('\n') ? inner : `\n${inner}\n`;
        }

        return parseInlineChildren(node);
    }

    function stripSurrogatePrefix(text, role) {
        if (!text) return '';
        if (role === 'user') {
            return text.replace(/^(?:用戶訊息|User message)\s*[:：]\s*/i, '');
        }
        if (role === 'assistant') {
            return text.replace(/^(?:助理訊息|Assistant message)\s*[:：]\s*/i, '');
        }
        return text;
    }

    function extractInteractiveOptions(msgEl) {
        const bubble = msgEl.querySelector('[data-hatch-assistant-message-body="true"] .hatch-chat-groupable-bubble');
        if (!bubble) return [];

        const optionContainers = bubble.querySelectorAll('[data-copy-exclude]');
        const options = [];
        const seen = new Set();

        for (const container of optionContainers) {
            const buttons = container.querySelectorAll('button[type="button"]');
            for (const btn of buttons) {
                if (btn.getAttribute('aria-label')) continue;
                const text = (btn.textContent || '').replace(/\s+/g, ' ').trim();
                if (!text || seen.has(text)) continue;
                seen.add(text);
                options.push(text);
            }
        }

        return options;
    }

    function extractMessageFromElement(msgEl) {
        const id = msgEl.getAttribute('data-message-id') || '';
        const role = msgEl.getAttribute('data-message-role') || msgEl.getAttribute('data-message-side') || 'unknown';
        const isVirtualized = !!msgEl.querySelector(':scope > div.opacity-0');

        if (!isVirtualized) {
            if (role === 'user') {
                const bubble = msgEl.querySelector('.hatch-chat-groupable-bubble');
                if (bubble) {
                    const paragraphs = Array.from(bubble.querySelectorAll('p[dir="auto"], p'));
                    const content = paragraphs.length > 0
                        ? paragraphs.map((p) => parseInlineChildren(p)).join('\n\n')
                        : parseInlineChildren(bubble);
                    const normalized = normalizeSpacing(content);
                    if (normalized) {
                        return { id, role, content: normalized, source: 'dom' };
                    }
                }
            } else {
                const body = msgEl.querySelector('[data-hatch-assistant-message-body="true"] .prose')
                    || msgEl.querySelector('[data-hatch-assistant-message-body="true"]')
                    || msgEl.querySelector('.prose');
                if (body) {
                    const rawMd = parseInlineChildren(body);
                    let normalized = demoteHeadings(normalizeSpacing(rawMd));
                    const options = extractInteractiveOptions(msgEl);
                    if (options.length > 0) {
                        const optionsMd = `> **選項**：\n${options.map((opt) => `> - ${opt}`).join('\n')}`;
                        normalized = normalized ? `${normalized}\n\n${optionsMd}` : optionsMd;
                    }
                    if (normalized) {
                        return { id, role, content: normalized, source: 'dom' };
                    }
                }
            }
        }

        // Fallback: sr-only accessibility/search surrogate kept on virtualized messages
        const surrogate = msgEl.querySelector('[data-message-accessibility-surrogate="true"]');
        if (surrogate) {
            const rawText = stripSurrogatePrefix(surrogate.textContent || '', role);
            const normalized = normalizeSpacing(rawText);
            if (normalized) {
                return { id, role, content: normalized, source: 'surrogate' };
            }
        }

        return null;
    }

    function findScrollContainer(logEl) {
        let el = logEl ? logEl.parentElement : null;
        while (el && el !== document.documentElement) {
            const style = getComputedStyle(el);
            if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
                return el;
            }
            el = el.parentElement;
        }
        return null;
    }

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function waitForAnimationFrame() {
        return new Promise((resolve) => requestAnimationFrame(() => resolve()));
    }

    function getTopScrollPosition(scroller) {
        const isReverse = getComputedStyle(scroller).flexDirection === 'column-reverse';
        const maxOffset = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        return isReverse ? -maxOffset : 0;
    }

    function scrollToTopForHistory(logEl, scroller) {
        const topSentinel = logEl.parentElement ? logEl.parentElement.querySelector('.h-px') : null;
        if (topSentinel) {
            topSentinel.scrollIntoView({ behavior: 'instant', block: 'start' });
        }
        scroller.scrollTop = getTopScrollPosition(scroller);
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
    }

    async function loadAllHistoryMessages(logEl, scroller, button) {
        const MAX_ROUNDS = 60;
        const POLL_INTERVAL_MS = 200;
        const WAIT_PER_ROUND_MS = 4000;
        const MAX_IDLE_ROUNDS = 4;
        let idleRounds = 0;

        for (let round = 0; round < MAX_ROUNDS; round++) {
            const beforeCount = logEl.querySelectorAll('[data-message-item="true"]').length;
            const beforeFirstId = logEl.querySelector('[data-message-item="true"]')?.getAttribute('data-message-id') || '';

            if (button) {
                button.textContent = idleRounds > 0
                    ? `載入歷史 ${beforeCount}（等待 ${idleRounds}/${MAX_IDLE_ROUNDS}）`
                    : `載入歷史 ${beforeCount}…`;
            }

            if (idleRounds > 0) {
                // Nudge slightly away from top so IntersectionObserver re-triggers on the sentinel
                const isReverse = getComputedStyle(scroller).flexDirection === 'column-reverse';
                const topPos = getTopScrollPosition(scroller);
                scroller.scrollTop = isReverse ? Math.min(0, topPos + 300) : topPos + 300;
                scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
                await waitForAnimationFrame();
                await sleep(150);
            }

            scrollToTopForHistory(logEl, scroller);
            await waitForAnimationFrame();

            let loaded = false;
            const startedAt = Date.now();
            while (Date.now() - startedAt < WAIT_PER_ROUND_MS) {
                await sleep(POLL_INTERVAL_MS);
                const nowCount = logEl.querySelectorAll('[data-message-item="true"]').length;
                const nowFirstId = logEl.querySelector('[data-message-item="true"]')?.getAttribute('data-message-id') || '';
                if (nowCount > beforeCount || (nowFirstId && nowFirstId !== beforeFirstId)) {
                    loaded = true;
                    break;
                }
            }

            if (loaded) {
                idleRounds = 0;
                await sleep(250);
            } else {
                idleRounds++;
                if (idleRounds >= MAX_IDLE_ROUNDS) {
                    break;
                }
            }
        }
    }

    function captureVisibleItems(logEl, messageMap) {
        for (const child of Array.from(logEl.children)) {
            if (!child.hasAttribute('data-message-item')) continue;
            const id = child.getAttribute('data-message-id');
            if (!id) continue;

            const existing = messageMap.get(id);
            if (existing && existing.source === 'dom') continue;

            const extracted = extractMessageFromElement(child);
            if (extracted) {
                messageMap.set(id, extracted);
            }
        }
    }

    async function collectThreadItems(button) {
        const logEl = document.querySelector('[role="log"]');
        if (!logEl) return [];

        const messageMap = new Map();
        const scroller = findScrollContainer(logEl);
        const originalScrollTop = scroller ? scroller.scrollTop : 0;

        try {
            // Phase 1: Scroll to top repeatedly so Muse lazy-loads all older history messages
            if (scroller && scroller.scrollHeight > scroller.clientHeight + 50) {
                await loadAllHistoryMessages(logEl, scroller, button);
            }

            const totalMessages = logEl.querySelectorAll('[data-message-item="true"]').length;
            const initialVirtualized = logEl.querySelectorAll('[data-message-item="true"] > div.opacity-0').length;

            // Capture whatever is currently rendered in DOM
            captureVisibleItems(logEl, messageMap);

            // Phase 2: Progressively scroll top-to-bottom to hydrate virtualized messages into full DOM
            if (scroller && initialVirtualized > 0 && scroller.scrollHeight > scroller.clientHeight + 100) {
                const isReverse = getComputedStyle(scroller).flexDirection === 'column-reverse';
                const step = Math.max(400, Math.floor(scroller.clientHeight * 0.8));

                const maxOffset = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
                const positions = [];
                if (isReverse) {
                    for (let pos = -maxOffset; pos < 0; pos += step) {
                        positions.push(pos);
                    }
                    positions.push(0);
                } else {
                    for (let pos = 0; pos < maxOffset; pos += step) {
                        positions.push(pos);
                    }
                    positions.push(maxOffset);
                }

                for (let i = 0; i < positions.length; i++) {
                    if (button) {
                        const pct = Math.round(((i + 1) / positions.length) * 100);
                        button.textContent = `掃描 ${pct}%`;
                    }
                    scroller.scrollTop = positions[i];
                    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
                    await waitForAnimationFrame();
                    await sleep(120);
                    captureVisibleItems(logEl, messageMap);

                    const domCount = Array.from(messageMap.values()).filter((m) => m.source === 'dom').length;
                    if (totalMessages > 0 && domCount >= totalMessages) {
                        break;
                    }
                }
            }
        } finally {
            if (scroller) {
                scroller.scrollTop = originalScrollTop;
            }
        }

        // Assemble final ordered list matching [role="log"] DOM order (preserving date separators)
        const items = [];
        let turnNum = 0;
        let lastRole = null;

        for (const child of Array.from(logEl.children)) {
            if (child.hasAttribute('data-message-item')) {
                const id = child.getAttribute('data-message-id');
                if (!id) continue;
                const msg = messageMap.get(id) || extractMessageFromElement(child);
                if (!msg) continue;

                const isUser = msg.role === 'user';
                if (isUser || lastRole !== msg.role || turnNum === 0) {
                    if (isUser || turnNum === 0) turnNum++;
                }
                lastRole = msg.role;

                items.push({
                    type: 'message',
                    id,
                    role: msg.role,
                    turnNum,
                    content: msg.content,
                    source: msg.source,
                    timestamp: extractTimestampFromMessageId(id)
                });
            } else {
                const text = (child.textContent || '').trim();
                if (text) {
                    items.push({
                        type: 'date',
                        text
                    });
                }
            }
        }

        return items;
    }

    function buildMarkdown(title, items) {
        const escapedTitle = title.replace(/"/g, '\\"');
        const exportedAt = formatUtc8Timestamp(new Date());
        const threadId = getThreadId();
        const messages = items.filter((item) => item.type === 'message');
        const domCount = messages.filter((m) => m.source === 'dom').length;
        const surrogateCount = messages.filter((m) => m.source === 'surrogate').length;
        const timestamps = messages.map((m) => m.timestamp).filter(Boolean);
        const convCreatedAt = timestamps.length > 0 ? formatUtc8Timestamp(timestamps[0]) : '';
        const convUpdatedAt = timestamps.length > 0 ? formatUtc8Timestamp(timestamps[timestamps.length - 1]) : '';

        const frontmatterLines = [
            '---',
            `parser: "Muse Thread to Markdown v${SCRIPT_VERSION}"`,
            `title: "${escapedTitle}"`,
            `url: "${window.location.href}"`,
            ...(threadId ? [`thread_id: "${threadId}"`] : []),
            ...(convCreatedAt ? [`created_at: "${convCreatedAt}"`] : []),
            ...(convUpdatedAt ? [`updated_at: "${convUpdatedAt}"`] : []),
            `exported_at: "${exportedAt}"`,
            `message_count: ${messages.length}`,
            ...(surrogateCount > 0 ? [`dom_captured: ${domCount}`, `surrogate_fallback: ${surrogateCount}`] : []),
            'tags:',
            '  - Muse',
            '---'
        ];

        let markdown = `${frontmatterLines.join('\n')}\n\n# ${title}\n\n`;

        for (const item of items) {
            if (item.type === 'date') {
                markdown += `### ${item.text}\n\n`;
            } else {
                const msgSupTs = formatSupUtc8Timestamp(item.timestamp);
                const supLine = msgSupTs ? `\n<sup>${msgSupTs}</sup>` : '';
                if (item.role === 'user') {
                    markdown += `## 👤 User ${item.turnNum}${supLine}\n\n${item.content}\n\n`;
                } else {
                    markdown += `## 🤖 Muse ${item.turnNum}${supLine}\n\n${item.content}\n\n`;
                }
            }
        }

        return markdown.trim() + '\n';
    }

    async function downloadMarkdown(button) {
        const title = getTitle();
        const items = await collectThreadItems(button);
        if (!items.some((item) => item.type === 'message')) {
            throw new Error('Could not find Muse thread messages.');
        }

        const markdownContent = buildMarkdown(title, items);
        const blob = new Blob([markdownContent], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${sanitizeFilename(title)}.md`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    let isExporting = false;

    async function handleExport(button) {
        if (isExporting) return;
        isExporting = true;
        button.disabled = true;

        try {
            button.textContent = '蒐集中...';
            await downloadMarkdown(button);
            button.textContent = '✓ 完成';
            setTimeout(() => {
                button.textContent = 'MD';
                button.disabled = false;
                isExporting = false;
            }, 1800);
        } catch (err) {
            console.error('Muse Thread to Markdown export error:', err);
            button.textContent = '⚠️ 失敗';
            setTimeout(() => {
                button.textContent = 'MD';
                button.disabled = false;
                isExporting = false;
            }, 2200);
        }
    }

    function syncButtonState() {
        if (isMuseThreadPage() && document.querySelector('[role="log"] [data-message-item="true"]')) {
            addStyles();
            createButton();
        } else {
            removeButton();
        }
    }

    syncButtonState();

    const observer = new MutationObserver(() => {
        syncButtonState();
    });
    observer.observe(document.body, {
        childList: true,
        subtree: true
    });
})();
