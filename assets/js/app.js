const { createApp, ref, reactive, computed, onMounted, onBeforeUnmount, watch, nextTick } = Vue;
const { useTokenUsage } = window.RPHubComposables;
const { createMessageRenderer } = window.RPHubMessageRenderer;
const { AppNavigation } = window.RPHubLayoutComponents;
const { requestChatCompletion, requestJson } = window.RPHubApiClient;
const { buildApiEndpoint, buildUserInputToolMessages } = window.RPHubApiUtils;
const RPHubImagePromptOptimizer = window.RPHubImagePromptOptimizer;
const {
    ActionConfirmModal,
    ActiveToolEditorModal,
    AddCharacterModal,
    AutoImageGenModal,
    CharacterExportModal,
    CharacterEditorModal,
    CharacterCard,
    CharacterDeck,
    ContextViewerModal,
    EmbeddedViewContent,
    GenerationTimer,
    ExportSelectionModal,
    ModelSelectorModal,
    ModalHeader,
    ModalShell,
    PaginationControls,
    PresetEditorModal,
    RegexEditorModal,
    RetryConfirmModal,
    SecretInput,
    SettingsHelp,
    SettingsPageHeader,
    MemoryBackfillModal,
    MemoryCitationModal,
    SessionManagerModal,
    StoryBranchModal,
    TokenUsageView,
    UiTemplatesView,
    UiTemplateEditorModal,
    UiTemplatePending,
    UpdateNotificationModal,
    UserSetupModal,
    WorldInfoEditorModal
} = window.RPHubComponents;
const {
    compressImage,
    defaultAvatar,
    generateUUID,
    getApiUsagePayload,
    getImageTagRegex,
    getToastIcon,
    normalizeApiUsage,
    parseCot, parseMessage,
    stringifyErrorDetail
} = window.RPHubUtils;
const {
    buildSummaryEmbeddingText,
    cosineSimilarity,
    flattenClassicMemories,
    getClassicMemoryKey,
    getNextClassicMemoryNo,
    getSummaryEmbedding,
    getSummarySources,
    markRuntimeRaw,
    normalizeEmbedding,
    numberClassicMemories,
    prepareClassicMemoriesForRuntime,
    quantizeEmbeddingForStorage,
    trimMemoryText
} = window.RPHubMemoryUtils;
const {
    appendEnhancedMemoryRecall,
    buildContextViewerState,
    buildConversationTurnSnapshot: createConversationTurnSnapshot,
    escapeXmlAttribute,
    getChatStats,
    getConversationTurnAtIndexFromSnapshot,
    getPostprocessedChatMessages: postprocessChatHistory,
    indentXmlText,
    injectContextMessages,
    isRoleMemoryContextContent,
    postprocessContextMessages,
    resolveWorldInfoEntries
} = window.RPHubContextUtils;
const {
    STORY_BRANCH_CHAT_EXPORT_TYPE,
    STORY_BRANCH_CHAT_EXPORT_VERSION,
    STORY_BRANCH_MAIN_ID,
    STORY_SESSION_MAIN_ID,
    createStoryRouteMap,
    getConversationBodyLength,
    getStoryBranchScopeId: buildStoryBranchScopeId,
    getStorySessionOwnerId,
    getStorySessionScopeId,
    normalizeStoryBranches
} = window.RPHubStoryBranches;
const {
    buildCotPresetContent,
    corePresets: BUILTIN_CORE_PRESETS,
    managedPresets: BUILTIN_PRESETS
} = window.RPHubBuiltinPresets;
const {
    applyUiTemplateUpdateListToTemplate,
    cloneUiObject,
    createExecutableHtmlIframe,
    findUiTemplateUpdateBlock,
    inferInitialUiTemplateState,
    normalizeUiTemplate,
    normalizeUiTemplateUpdateList,
    parseUiTemplateUpdates,
    renderUiTemplateHtml,
    sanitizeUiTemplateImportEntry,
    setUiTemplateValue,
    stringifyUiSchema,
    stripUiTemplateUpdateBlock
} = window.RPHubUiTemplateUtils;
const {
    cloneForStorage,
    commitBackup,
    deleteScopedStoredValue,
    deleteStoredValue,
    getLegacyDb,
    getMainDb,
    getScopedStoredValue,
    getStoredValue,
    getStorageLogicalKey,
    initDB,
    isDatabaseClosingError,
    prepareListSave,
    readStorageKeys,
    setScopedStoredValue,
    setStoredValue,
    setStoredValues
} = window.RPHubStorage;
const { prompts: BUILTIN_PROMPTS } = window.RPHubBuiltinContent;
const RPHubImageProviders = window.RPHubImageProviders;
const RPHubImageAssets = window.RPHubImageAssets;
const RPHubImageGeneration = window.RPHubImageGeneration;
const {
    activeTools: activeToolConfig,
    apiProviderOptions,
    defaultApiConfig: DEFAULT_API_CONFIG,
    defaultApiProviderId: DEFAULT_API_PROVIDER_ID,
    imageGenBaseUrl: IMAGE_GEN_BASE_URL,
    latestUpdate: latestUpdateConfig,
    systemRegexNames,
    systemWorldInfoNames,
    uiOptions
} = window.RPHubConfig;

// Configure marked to disable indented code blocks
// This allows indented HTML (like details/summary) to be rendered as HTML instead of code
marked.use({
    breaks: true,
    tokenizer: {
        // Disable the indentation-based code block tokenizer
        code(src) {
            return undefined;
        }
    }
});

const RollingText = {
    props: { value: { type: [String, Number], default: '' } },
    setup(props) {
        const text = computed(() => String(props.value ?? ''));
        const characters = computed(() => Array.from(text.value));
        return { characters, text };
    },
    template: `
        <span class="inline-flex" :aria-label="text">
            <span v-for="(character, index) in characters" :key="index" class="inline-grid overflow-hidden">
                <transition name="usage-roll" appear>
                    <span :key="character" class="col-start-1 row-start-1" aria-hidden="true">{{ character }}</span>
                </transition>
            </span>
        </span>`
};

const extractSuggestionsFromText = rawMain => {
    const text = String(rawMain ?? '').trim();
    const tryParse = source => {
        try {
            const parsed = JSON.parse(source);
            return Array.isArray(parsed?.suggestions) ? parsed.suggestions : null;
        } catch (_) {
            return null;
        }
    };

    // 1. Direct JSON (allowing a single outer Markdown fence).
    const unfenced = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    const direct = tryParse(unfenced);
    if (direct) return direct;

    // 2. Any fenced JSON block in the reply.
    for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
        const fenced = tryParse(match[1]);
        if (fenced) return fenced;
    }

    // 3. Balanced { ... } objects, ignoring braces inside strings and escaped quotes.
    const findBalancedObject = start => {
        let depth = 0;
        let inString = false;
        let escaped = false;
        for (let i = start; i < text.length; i++) {
            const ch = text[i];
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === '\\') escaped = true;
                else if (ch === '"') inString = false;
                continue;
            }
            if (ch === '"') inString = true;
            else if (ch === '{') depth++;
            else if (ch === '}') {
                depth--;
                if (depth === 0) return text.slice(start, i + 1);
                if (depth < 0) return null;
            }
        }
        return null;
    };
    for (let i = 0; i < text.length; i++) {
        if (text[i] !== '{') continue;
        const candidate = findBalancedObject(i);
        if (!candidate) continue;
        const parsed = tryParse(candidate);
        if (parsed) return parsed;
    }

    throw new SyntaxError();
};

const app = createApp({
    components: {
        ActionConfirmModal,
        ActiveToolEditorModal,
        AddCharacterModal,
        AppNavigation,
        AutoImageGenModal,
        CharacterExportModal,
        CharacterEditorModal,
        CharacterCard,
        CharacterDeck,
        GreetingSwitcher: window.RPHubGreetings.GreetingSwitcher,
        // 每个气泡独立跟踪变化，流式回复只重绘正在更新的消息。
        ChatMessageRow: (_, { slots }) => slots.default(),
        CustomSelect: window.RPHubCustomSelect,
        ContextViewerModal,
        EmbeddedViewContent,
        GenerationTimer,
        ExportSelectionModal,
        ModelSelectorModal,
        PaginationControls,
        PresetEditorModal,
        RegexEditorModal,
        RetryConfirmModal,
        RollingText,
        SecretInput,
        SettingsHelp,
        SettingsPageHeader,
        MemoryBackfillModal,
        MemoryCitationModal,
        SessionManagerModal,
        StoryBranchModal,
        TokenUsageView,
        UiTemplatesView,
        UiTemplateEditorModal,
        UpdateNotificationModal,
        UiTemplatePending,
        UserSetupModal,
        WorldInfoEditorModal
    },
    setup() {
        const cardUtils = window.RPHubCardUtils;
        const {
            fontSizeRange,
            imageCounts: imageGenCountOptions,
            imageModels: imageModelOptions,
            imageSizes: imageSizeOptions,
            imageStyles: imageStyleOptions,
            popularModelFamilies,
            presetRoleDisplayLabels,
            presetRoles: presetRoleOptions,
            uiTemplatePlacements: uiTemplatePlacementOptions,
            worldInfoPositions: worldInfoPositionOptions
        } = uiOptions;
        const ACTIVE_TOOL_KEYWORD_TYPE = activeToolConfig.types.keyword;
        const ACTIVE_TOOL_WEB_TYPE = activeToolConfig.types.web;
        const ACTIVE_TOOL_RANDOM_TYPE = activeToolConfig.types.random;
        const ACTIVE_TOOL_MIN_RESULT_COUNT = activeToolConfig.resultCount.min;
        const ACTIVE_TOOL_DEFAULT_RESULT_COUNT = activeToolConfig.resultCount.default;
        const ACTIVE_TOOL_MAX_RESULT_COUNT = activeToolConfig.resultCount.max;
        const ACTIVE_TOOL_RESULT_COUNT_VERSION = activeToolConfig.resultCount.version;
        const ACTIVE_TOOL_MAX_AUTO_CONTINUE = activeToolConfig.maxAutoContinue;
        const ACTIVE_TOOL_AGGRESSIVENESS_ADAPTIVE = activeToolConfig.aggressiveness.adaptive;
        const ACTIVE_TOOL_AGGRESSIVENESS_OPTIONS = activeToolConfig.aggressiveness.options;
        const ACTIVE_TOOL_REMINDERS = activeToolConfig.aggressiveness.reminders;
        const ACTIVE_TOOL_TAVILY_ENDPOINT = activeToolConfig.tavily.searchEndpoint;
        const ACTIVE_TOOL_TAVILY_EXTRACT_ENDPOINT = activeToolConfig.tavily.extractEndpoint;
        const ACTIVE_TOOL_TAVILY_SEARCH_DEPTH = activeToolConfig.tavily.searchDepth;
        const ACTIVE_TOOL_TAVILY_EXTRACT_MAX_URLS = ACTIVE_TOOL_DEFAULT_RESULT_COUNT;
        const getDefaultActiveToolDefinitions = () => activeToolConfig.defaults.map(tool => ({ ...tool }));

        // --- State ---
        const globalConfirmModal = ref({
            show: false,
            title: '',
            message: '',
            onConfirm: null,
            onCancel: null
        });
        const updateModalRef = ref(null);

        const showVueConfirmModal = (title, message) => {
            return new Promise((resolve) => {
                globalConfirmModal.value = {
                    show: true,
                    title,
                    message,
                    onConfirm: () => {
                        globalConfirmModal.value.show = false;
                        resolve(true);
                    },
                    onCancel: () => {
                        globalConfirmModal.value.show = false;
                        resolve(false);
                    }
                };
            });
        };

        const currentView = ref('chat');
        const isNavigationOpen = ref(false);
        const showDescriptionPanel = ref(false);
        const showModelSelector = ref(false);
        const modelSelectionTarget = ref('model');
        const showChatModelSelector = ref(false);
        const showCharacterEditor = ref(false);
        const showPresetEditor = ref(false);
        const showUiTemplateEditor = ref(false);
        const uiTemplateUpdateStatus = reactive({ state: 'idle', message: '待命', targetMessageId: null });
        let uiTemplateUpdateSeq = 0;
        let uiTemplateUpdateAbortController = null;
        const showRegexEditor = ref(false);
        const showWorldInfoEditor = ref(false);
        const showActiveToolEditor = ref(false);
        const showUserSetupModal = ref(false);
        const showAutoImageGenModal = ref(false);
        // 仅保存本轮原生 assistant/tool 消息，不写入用户消息或长期记忆。
        const activeToolMessages = [];
        const tempUserSetup = reactive({ name: '', description: '', person: 'second' });
        const characterDisplayLimit = ref(8);
        const hasOpenedCharacterManager = ref(false);
        const isDesktopCharacterLayout = ref(window.innerWidth >= 768);

        // Quota State
        const quotaValue = ref(0);
        const quotaLoading = ref(false);
        const quotaError = ref(false);

        const fetchQuota = async () => {
            if (colabDefault.value) return;
            quotaLoading.value = true;
            quotaError.value = false;
            try {
                // Only sta1n-nai has quota balance; never send another provider's key to STA1N.
                if (settings.imageProviderId !== 'sta1n-nai') {
                    quotaValue.value = 0;
                    return;
                }
                const imageGenToken = String(imageProviderKeys['sta1n-nai'] || '').trim();
                if (!imageGenToken) {
                    quotaValue.value = 0;
                    return;
                }
                const result = await imageGenerationService.fetchBalance('sta1n-nai', {
                    snapshot: { ...getImageProviderSlot('sta1n-nai'), key: imageGenToken }
                });
                if (result?.supported === false || !Number.isFinite(Number(result?.balance))) {
                    quotaError.value = true;
                } else {
                    quotaValue.value = Number(result.balance);
                }
            } catch (e) {
                console.error('Quota fetch error:', e);
                quotaError.value = true;
            } finally {
                quotaLoading.value = false;
            }
        };

        const showConfirmModal = ref(false);
        const confirmMessage = ref('');
        const confirmCallback = ref(null);
        const showMemoryBackfillModal = ref(false);
        const isGenerating = ref(false);
        const isReceiving = ref(false);
        const isThinking = ref(false);
        const activeToolContinuationMessageId = ref(null);
        const activeToolContinuationToolCallId = ref(null);
        const activeToolContinuationHasResponse = ref(false);
        const activeToolHandoffPending = ref(false);
        const activeToolQueueRunning = ref(false);
        const activeToolContinuationPending = ref(false);
        let activeToolQueueAbortController = null;
        const abortController = ref(null);
        const userInput = ref('');
        const pendingCardInteraction = ref('');
        const pendingChatImages = ref([]);
        const pendingChatImageReadCount = ref(0);
        let chatImageSelectionEpoch = 0;
        const modelSearchQuery = ref('');
        const activeModelTag = ref('all');
        const characterSearchQuery = ref('');
        const selectorProviderId = ref('');
        const modelCatalogs = reactive(new Map());
        const toasts = ref([]);
        let toastIdSeed = 0;
        const chatContainer = ref(null);
        const isChatFullscreen = ref(false);
        const isMobileKeyboardOpen = ref(false);
        const inputIsland = ref(null);
        const isMobileComposerCollapsed = ref(false);
        let suppressMobileAutoExpandAtBottom = false;
        let hasLeftBottomAfterOutsideCollapse = false;
        let lastChatScrollTop = 0;
        let expectedProgrammaticScrollTop = null;
        let pendingOutsideCollapse = false;
        const inputBox = ref(null);
        const messageElements = ref([]);
        let mobileViewportRaf = null;
        let mobileKeyboardBlurTimer = null;
        let composerResizeTimer = null;
        let lastAppliedMobileViewportHeight = 0;
        let lastAppliedMobileKeyboardInset = 0;
        let lastAppliedMobileBackgroundHeight = 0;

        // 翻页加载的旧气泡离开阅读区后只占原高度，编辑中和带交互内容的气泡保持原样。
        const offscreenRowHeights = reactive(new WeakMap());
        let historyRowObserver;
        const updateHistoryRows = entries => {
            for (const { target, isIntersecting, boundingClientRect } of entries) {
                const message = chatHistory.value[target.dataset.chatIndex];
                if (!message || !target.isConnected) continue;
                if (isIntersecting) offscreenRowHeights.delete(message);
                else if (boundingClientRect.height && !message.isEditing_Message
                    && !target.querySelector('iframe, video, audio, details[open], .markdown-body img, .generated-image-card, .ui-template-message-block, :focus')) {
                    offscreenRowHeights.set(message, boundingClientRect.height);
                }
            }
        };
        let scrollRevealObserver = null;
        const initScrollReveal = () => {
            if (window.IntersectionObserver) {
                scrollRevealObserver = new IntersectionObserver((entries) => {
                    entries.forEach(entry => {
                        if (entry.isIntersecting) {
                            entry.target.dataset.revealed = 'true';
                            entry.target.classList.add('reveal-active');
                            scrollRevealObserver.unobserve(entry.target);
                        }
                    });
                }, {
                    threshold: 0,
                    rootMargin: '50px 0px 50px 0px'
                });
            }
        };

        // Watch for changes in the message list to observe new bubbles
        watch(messageElements, (newEls) => {
            if (!scrollRevealObserver) initScrollReveal();
            if (scrollRevealObserver && newEls) {
                newEls.forEach(el => {
                    const message = chatHistory.value[el.dataset.chatIndex];
                    if (message?.skipReveal && !message.shouldAnimate && el.dataset.chatIndex < chatHistory.value.length - 2) {
                        historyRowObserver ??= new IntersectionObserver(updateHistoryRows, {
                            root: chatContainer.value, rootMargin: '2400px 0px'
                        });
                        historyRowObserver.observe(el);
                    }
                    if (el.dataset.revealed !== 'true' && !el.classList.contains('reveal-active')) {
                        scrollRevealObserver.observe(el);
                    }
                });
            }
        }, { deep: true, flush: 'post' });


        const autoResizeInput = () => {
            if (inputBox.value) {
                inputBox.value.style.height = 'auto';
                if (userInput.value === '' || isMobileComposerCollapsed.value) {
                    inputBox.value.style.height = '';
                } else {
                    inputBox.value.style.height = inputBox.value.scrollHeight + 'px';
                }
            }
        };

        watch(isMobileComposerCollapsed, (collapsed, wasCollapsed) => {
            if (wasCollapsed && !collapsed) {
                nextTick(autoResizeInput);
                clearTimeout(composerResizeTimer);
                composerResizeTimer = setTimeout(autoResizeInput, 400);
            }
        });

        const canAutoCollapseMobileComposer = () => {
            if (!isMobileComposerViewport()) return false;
            if (isMobileKeyboardOpen.value) return false;
            if (document.activeElement && inputIsland.value?.contains(document.activeElement)) return false;
            if (userInput.value.trim()) return false;
            if (pendingChatImages.value.length > 0 || pendingChatImageReadCount.value > 0) return false;
            if (pendingCardInteraction.value) return false;
            if (showChatModelSelector.value) return false;
            if (anko?.draft?.open) return false;
            return true;
        };

        const markProgrammaticChatScroll = (container) => {
            if (!container) return;
            expectedProgrammaticScrollTop = container.scrollTop;
            lastChatScrollTop = container.scrollTop;
        };

        const resetMobileComposerCollapseState = () => {
            isMobileComposerCollapsed.value = false;
            suppressMobileAutoExpandAtBottom = false;
            hasLeftBottomAfterOutsideCollapse = false;
            pendingOutsideCollapse = false;
            expectedProgrammaticScrollTop = null;
            lastChatScrollTop = chatContainer.value ? chatContainer.value.scrollTop : 0;
        };

        const expandMobileComposer = () => {
            suppressMobileAutoExpandAtBottom = false;
            hasLeftBottomAfterOutsideCollapse = false;
            pendingOutsideCollapse = false;
            isMobileComposerCollapsed.value = false;
        };

        const collapseMobileComposer = ({ fromOutsideTap = false } = {}) => {
            if (!canAutoCollapseMobileComposer()) return;
            if (fromOutsideTap) {
                const container = chatContainer.value;
                const distanceFromBottom = container
                    ? container.scrollHeight - container.clientHeight - container.scrollTop
                    : 0;
                if (distanceFromBottom <= 40) {
                    suppressMobileAutoExpandAtBottom = true;
                    hasLeftBottomAfterOutsideCollapse = false;
                }
            }
            isMobileComposerCollapsed.value = true;
        };

        const handleChatContainerClick = () => {
            if (showChatModelSelector.value) {
                showChatModelSelector.value = false;
                return;
            }
            collapseMobileComposer({ fromOutsideTap: true });
            if (isMobileComposerCollapsed.value) {
                pendingOutsideCollapse = false;
                return;
            }
            const hasComposerContent = !!userInput.value.trim()
                || pendingChatImages.value.length > 0
                || pendingChatImageReadCount.value > 0
                || !!pendingCardInteraction.value
                || !!anko?.draft?.open;
            pendingOutsideCollapse = isMobileComposerViewport()
                && !hasComposerContent
                && (isMobileKeyboardOpen.value || document.activeElement === inputBox.value);
        };

        let fillingFromReplySuggestion = false;
        watch(userInput, (value) => {
            if (value && isMobileComposerCollapsed.value && !fillingFromReplySuggestion) {
                expandMobileComposer();
            }
            nextTick(autoResizeInput);
        });

        const isMobileViewport = () => (
            (window.matchMedia && window.matchMedia('(max-width: 768px)').matches)
            || window.innerWidth <= 768
        );
        const isMobileComposerViewport = () => (
            (window.matchMedia && window.matchMedia('(max-width: 767px)').matches)
            || window.innerWidth <= 767
        );

        const toggleNavigation = () => {
            isNavigationOpen.value = !isNavigationOpen.value;
        };

        const closeNavigation = () => {
            isNavigationOpen.value = false;
        };

        const applyMobileVisualViewportHeight = (height, { force = false } = {}) => {
            if (!Number.isFinite(height) || height <= 0) return;
            const safeHeight = Math.max(320, Math.round(height));
            if (!force && Math.abs(safeHeight - lastAppliedMobileViewportHeight) < 2) return;
            lastAppliedMobileViewportHeight = safeHeight;
            document.documentElement.style.setProperty('--app-visual-height', `${safeHeight}px`);
            const appElement = document.getElementById('app');
            if (appElement?.style.height) appElement.style.height = '';
        };

        const applyMobileKeyboardInset = (inset, { force = false } = {}) => {
            const safeInset = Math.max(0, Math.round(Number(inset) || 0));
            if (!force && Math.abs(safeInset - lastAppliedMobileKeyboardInset) < 2) return;
            lastAppliedMobileKeyboardInset = safeInset;
            document.documentElement.style.setProperty('--keyboard-inset', `${safeInset}px`);
        };

        const applyMobileBackgroundHeight = (height, { force = false } = {}) => {
            if (!Number.isFinite(height) || height <= 0) return;
            const safeHeight = Math.max(
                320,
                Math.round(height),
                lastAppliedMobileBackgroundHeight
            );
            if (!force && Math.abs(safeHeight - lastAppliedMobileBackgroundHeight) < 2) return;
            lastAppliedMobileBackgroundHeight = safeHeight;
            document.documentElement.style.setProperty('--chat-bg-height', `${safeHeight}px`);
        };

        const syncMobileVisualViewport = ({ force = false } = {}) => {
            if (!isMobileViewport()) {
                closeNavigation();
                isMobileKeyboardOpen.value = false;
                resetMobileComposerCollapseState();
                lastAppliedMobileViewportHeight = 0;
                lastAppliedMobileKeyboardInset = 0;
                lastAppliedMobileBackgroundHeight = 0;
                document.documentElement.style.removeProperty('--app-visual-height');
                document.documentElement.style.removeProperty('--keyboard-inset');
                document.documentElement.style.removeProperty('--chat-bg-height');
                return;
            }

            const viewport = window.visualViewport;
            const height = viewport?.height || window.innerHeight || document.documentElement.clientHeight;
            const layoutHeight = window.innerHeight || document.documentElement.clientHeight || height;
            const viewportOffsetTop = viewport?.offsetTop || 0;
            const visualHeightForLayout = viewport ? height + viewportOffsetTop : height;
            const inputFocused = document.activeElement === inputBox.value;
            const keyboardInset = viewport
                ? Math.max(0, layoutHeight - height - viewportOffsetTop)
                : 0;
            const viewportCompressed = viewport && height < layoutHeight - 80;
            const keyboardOpen = !!(viewportCompressed || keyboardInset > 40);
            const keyboardInsetForLayout = keyboardOpen ? keyboardInset : 0;
            const appHeightForLayout = keyboardInsetForLayout > 0 ? layoutHeight : visualHeightForLayout;
            const freezeBackground = inputFocused || keyboardOpen || isMobileKeyboardOpen.value;
            const backgroundHeight = freezeBackground
                ? Math.max(lastAppliedMobileBackgroundHeight, lastAppliedMobileViewportHeight, appHeightForLayout)
                : Math.max(layoutHeight, visualHeightForLayout);

            applyMobileVisualViewportHeight(appHeightForLayout, { force });
            applyMobileKeyboardInset(keyboardInsetForLayout, { force });
            applyMobileBackgroundHeight(backgroundHeight, { force });
            isMobileKeyboardOpen.value = !!(inputFocused || keyboardOpen);
            const isComposerFocused = !!(document.activeElement && inputIsland.value?.contains(document.activeElement));
            if (!isMobileKeyboardOpen.value && !isComposerFocused && pendingOutsideCollapse) {
                pendingOutsideCollapse = false;
                collapseMobileComposer({ fromOutsideTap: true });
            }
        };

        const scheduleMobileVisualViewportSync = (options = {}) => {
            if (mobileViewportRaf) cancelAnimationFrame(mobileViewportRaf);
            mobileViewportRaf = requestAnimationFrame(() => {
                mobileViewportRaf = null;
                syncMobileVisualViewport(options);
            });
        };

        const handleChatInputFocus = () => {
            if (!isMobileViewport()) return;
            clearTimeout(mobileKeyboardBlurTimer);
            pendingOutsideCollapse = false;
            isMobileKeyboardOpen.value = true;
            scheduleMobileVisualViewportSync({ force: true });
        };

        const handleChatInputBlur = () => {
            clearTimeout(mobileKeyboardBlurTimer);
            mobileKeyboardBlurTimer = setTimeout(() => {
                scheduleMobileVisualViewportSync({ force: true });
            }, 180);
        };

        const handleMobileViewportResize = () => {
            isDesktopCharacterLayout.value = window.innerWidth >= 768;
            if (!isMobileComposerViewport()) resetMobileComposerCollapseState();
            scheduleMobileVisualViewportSync();
        };
        const handleMobileOrientationChange = () => {
            lastAppliedMobileBackgroundHeight = 0;
            document.documentElement.style.removeProperty('--chat-bg-height');
            scheduleMobileVisualViewportSync({ force: true });
        };

        // Service Status
        const apiStatus = ref('unknown'); // 'unknown', 'checking', 'connected', 'error'
        const apiLatency = ref(0);
        const imageGenStatus = ref('unknown');
        const imageGenLatency = ref(0);

        const user = reactive({
            name: '请前往设置自定义你的名称',
            description: '',
            preferences: '',
            avatar: '',
            person: 'second', //记录人称偏好：second 或 third
        });
        const replaceUserNamePlaceholder = (value) => String(value ?? '')
            .replace(/\{\{\s*user\s*\}\}/gi, () => String(user.name || '').trim());
        const buildUserInfoPrompt = () => BUILTIN_PROMPTS.buildUserInfoPrompt(user);
        const getCurrentCharacterPrompt = () => BUILTIN_PROMPTS.buildCharacterPrompt(currentCharacter.value);

        const userProfiles = ref([]);
        const activeProfileId = ref(null);
        const showProfileDropdown = ref(false);

        watch(user, (newVal) => {
            if (activeProfileId.value) {
                const profileIndex = userProfiles.value.findIndex(p => p.uuid === activeProfileId.value);
                if (profileIndex !== -1) {
                    const currentProfile = userProfiles.value[profileIndex];
                    if (currentProfile.name !== newVal.name ||
                        currentProfile.description !== newVal.description ||
                        currentProfile.preferences !== newVal.preferences ||
                        currentProfile.avatar !== newVal.avatar ||
                        currentProfile.person !== newVal.person) {
                        userProfiles.value[profileIndex] = JSON.parse(JSON.stringify(newVal));
                        userProfiles.value[profileIndex].uuid = activeProfileId.value;
                    }
                }
            }
        }, { deep: true });

        const MAX_CONTEXT_SIZE = 1000000;

        const settings = reactive({
            apiUrl: DEFAULT_API_CONFIG.apiUrl,
            apiKey: DEFAULT_API_CONFIG.apiKey,
            apiProviderId: DEFAULT_API_PROVIDER_ID,
            apiProviderKeys: {},
            customApiUrl: '',
            model: DEFAULT_API_CONFIG.model,
            chatProviderId: '',
            assistModel: '',
            assistProviderId: '',
            assistReasoningEffort: 'none',
            contextSize: MAX_CONTEXT_SIZE,
            temperature: 1.0,
            reasoningEffort: '',
            stream: true,
            activeToolAggressiveness: 'adaptive',

            useCharacterBackground: true,
            immersiveMode: false,
            showLatestUsageBar: false,
            showAnkoButton: false,
            preventTruncation: false,
            styleFilterEnabled: true,
            replyAssistEnabled: true,
            uiTemplateEnabled: false,
            uiTemplateModel: '',
            uiTemplateAnalysisDepth: 4,
            uiTemplateInjectContext: false,
            uiTemplateMainModelAnalysis: true,
            fontSize: window.innerWidth > 768 ? 16 : 14,
            ...RPHubImageProviders.createDefaultSettingsFragment(),
            imageStyle: 'vertical',
            customImageArtists: '',
            imageModel: 'nai-diffusion-4-5-full',
            imageSize: '竖图',
            imageGenCount: 2,
            imageRefineEnabled: false,
            imageRefineProviderId: '',
            imageRefineTrigger: 'nsfw',
            imageRefinePrompt: '',
            imageRefineModel: '',
            // Preserve original settings for old backups. New selections never write slots.
            qualityModel: DEFAULT_API_CONFIG.qualityModel,
            balancedModel: DEFAULT_API_CONFIG.balancedModel,
            fastModel: DEFAULT_API_CONFIG.fastModel,
            updateChannel: 'stable',
            updateNotifyChannel: 'both'
        });

        // --- App Update Settings ---
        const UPDATE_CHANNEL_SELECTED_KEY = window.RPHubUpdateCheck?.UPDATE_CHANNEL_SELECTED_KEY
            || 'rphub:update-channel-selected:momijineko';
        const UPDATE_NOTIFY_CHANNEL_KEY = 'rphub:update-notify-channel:momijineko';
        const readStoredNotifyChannel = () => {
            try {
                const value = localStorage.getItem(UPDATE_NOTIFY_CHANNEL_KEY);
                return value === 'both' || value === 'in-app' || value === 'system' ? value : '';
            } catch {
                return '';
            }
        };
        const storedNotifyChannel = readStoredNotifyChannel();
        if (storedNotifyChannel) settings.updateNotifyChannel = storedNotifyChannel;
        const getNativeUpdaterPlugin = () => (window.RPHubUpdateCheck?.getNativeUpdater?.() || null);
        const isNativeApp = ref(Boolean(window.RPHubUpdateCheck?.isNativeUpdaterAvailable?.()));
        const updateAppInfo = ref(null);
        const updateCheckState = ref(null);
        const updateChecking = ref(false);
        const notificationPermissionState = ref('not_required');
        const updateChannelOptions = [
            { value: 'stable', label: '仅正式版' },
            { value: 'dev', label: '包含开发版（含正式版）' },
            { value: 'off', label: '关闭自动检查' }
        ];
        const updateNotifyChannelOptions = [
            { value: 'both', label: '应用内弹窗 + 系统通知' },
            { value: 'in-app', label: '仅应用内弹窗' },
            { value: 'system', label: '仅系统通知' }
        ];
        const currentAppVersionText = computed(() => {
            const info = updateAppInfo.value;
            if (isNativeApp.value && info?.versionName) {
                return info.versionCode !== undefined && info.versionCode !== null
                    ? `${info.versionName} (${info.versionCode})` : info.versionName;
            }
            return info?.versionName || latestUpdateConfig.forkVersion || '';
        });
        const notificationPermissionText = computed(() => ({
            granted: '已授权',
            prompt: '未授权（可请求授权）',
            denied: '已拒绝（需前往系统设置开启）',
            not_required: '当前系统无需申请'
        }[notificationPermissionState.value] || notificationPermissionState.value));
        const showNotificationPermissionGuide = computed(() => isNativeApp.value
            && (settings.updateNotifyChannel === 'both' || settings.updateNotifyChannel === 'system'));
        const updateReleaseUrl = computed(() => {
            if (settings.updateChannel === 'off') return '';
            const state = updateCheckState.value;
            if (!state) return '';
            const checkApi = window.RPHubUpdateCheck;
            if (!checkApi) return '';
            const version = state.latestVersion || state.version;
            const rawTag = state.latestTag || state.tag
                || (version ? `${checkApi.TAG_PREFIX || 'momijineko-v'}${version}` : '');
            const parsed = checkApi.parseVersionTag?.(rawTag);
            // Only a validated tag may produce a release link.
            return parsed ? (checkApi.buildReleaseUrl?.(parsed.tag) || '') : '';
        });
        const updateStatusText = computed(() => {
            if (settings.updateChannel === 'off') return '已关闭自动检查，如需检查请先选择发布通道';
            if (updateChecking.value) return '正在检查更新…';
            const state = updateCheckState.value;
            if (!state) return '尚未检查更新';
            const version = state.latestVersion || state.version || '';
            switch (state.status) {
                case 'up_to_date': return '已是最新版本';
                case 'update_available': return `发现新版本 ${version}`;
                case 'disabled': return '已关闭自动检查，如需检查请先选择发布通道';
                case 'rate_limited':
                case 'error': return `检查失败：${state.message || state.status}`;
                default: return '';
            }
        });
        const updateLastCheckedText = computed(() => {
            const checkedAt = Number(updateCheckState.value?.checkedAt);
            return Number.isFinite(checkedAt) && checkedAt > 0
                ? `上次检查：${new Date(checkedAt).toLocaleString()}` : '';
        });
        const refreshNotificationPermission = async () => {
            const plugin = getNativeUpdaterPlugin();
            if (!isNativeApp.value || !plugin?.getNotificationPermission) return;
            try {
                const result = await plugin.getNotificationPermission();
                if (result?.state) notificationPermissionState.value = result.state;
            } catch { /* Permission query is best-effort. */ }
        };
        // Returning from the system settings page must refresh the cached permission state.
        const refreshNotificationPermissionOnVisible = () => {
            if (document.hidden || !isNativeApp.value) return;
            refreshNotificationPermission();
        };
        const handleUpdateAppInfo = (info) => {
            if (!info) return;
            updateAppInfo.value = info;
            refreshNotificationPermission();
        };
        const handleUpdateChannelInit = (payload) => {
            const channel = typeof payload === 'string' ? payload : payload?.channel;
            if (!updateChannelOptions.some(option => option.value === channel)) return;
            if (settings.updateChannel !== channel) settings.updateChannel = channel;
        };
        const handleUpdateCheckState = (state) => {
            if (state) updateCheckState.value = state;
        };
        const onUpdateChannelChange = (value) => {
            if (!updateChannelOptions.some(option => option.value === value)) return;
            settings.updateChannel = value;
            updateCheckState.value = null;
            try { localStorage.setItem(UPDATE_CHANNEL_SELECTED_KEY, value); } catch { /* Ignore storage errors. */ }
            if (typeof saveData === 'function') {
                saveData({ saveChat: false, saveCharacters: false, saveMemories: false }).catch(() => {});
            }
            updateModalRef.value?.invalidateChannel?.(value);
            updateModalRef.value?.syncNativeSettings({
                channel: value, notifyChannel: settings.updateNotifyChannel
            });
        };
        const checkAppUpdateNow = async () => {
            if (updateChecking.value || settings.updateChannel === 'off') return;
            const requestChannel = settings.updateChannel;
            updateChecking.value = true;
            try {
                await updateModalRef.value?.syncNativeSettings({
                    channel: requestChannel, notifyChannel: settings.updateNotifyChannel
                });
                // The settings write may have waited behind an older one: if the user switched
                // channels meanwhile, neither the request nor its reply belongs to the current UI.
                if (settings.updateChannel !== requestChannel) return;
                const result = await updateModalRef.value?.checkNow({ force: true, triggerNotification: false });
                if (result && settings.updateChannel === requestChannel) updateCheckState.value = result;
            } catch (error) {
                if (settings.updateChannel !== requestChannel) return;
                updateCheckState.value = {
                    status: 'error', checkedAt: Date.now(), message: error?.message || String(error)
                };
            } finally {
                updateChecking.value = false;
                refreshNotificationPermission();
            }
        };
        const requestUpdateNotificationPermission = async () => {
            const plugin = getNativeUpdaterPlugin();
            if (!plugin?.requestNotificationPermission) return;
            try {
                const result = await plugin.requestNotificationPermission();
                if (result?.state) notificationPermissionState.value = result.state;
            } catch (error) {
                showToast('无法请求通知权限：' + (error?.message || String(error)), 'warning');
            }
        };
        const openUpdateNotificationSettings = async () => {
            const plugin = getNativeUpdaterPlugin();
            try {
                await plugin?.openNotificationSettings?.();
            } catch (error) {
                showToast('无法打开通知设置：' + (error?.message || String(error)), 'warning');
            }
        };
        const openUpdateReleasePage = async (url) => {
            const checkApi = window.RPHubUpdateCheck;
            const targetUrl = checkApi?.isSafeReleaseUrl?.(url) ? url : updateReleaseUrl.value;
            if (!targetUrl) return;
            const plugin = getNativeUpdaterPlugin();
            if (isNativeApp.value && plugin?.openReleasePage) {
                try {
                    await plugin.openReleasePage({ url: targetUrl });
                    return;
                } catch { /* Fall back to window.open below. */ }
            }
            window.open(targetUrl, '_blank', 'noopener,noreferrer');
        };
        watch(currentView, view => {
            if (view === 'settings') refreshNotificationPermission();
        });
        watch(() => settings.updateNotifyChannel, notifyChannel => {
            if (notifyChannel === 'both' || notifyChannel === 'in-app' || notifyChannel === 'system') {
                try { localStorage.setItem(UPDATE_NOTIFY_CHANNEL_KEY, notifyChannel); } catch { /* Ignore storage errors. */ }
            }
            if (typeof saveData === 'function') {
                saveData({ saveChat: false, saveCharacters: false, saveMemories: false }).catch(() => {});
            }
            updateModalRef.value?.syncNativeSettings({ channel: settings.updateChannel, notifyChannel });
        });
        if (isNativeApp.value) {
            refreshNotificationPermission();
        }

        const v5UnsupportedImageStyles = new Set(['r18', 'lolita25d', 'anime']);
        const availableImageStyleOptions = computed(() => settings.imageModel === 'nai-diffusion-5-full'
            ? imageStyleOptions.filter(option => !v5UnsupportedImageStyles.has(option.value))
            : imageStyleOptions);
        const naturalStylePresets = RPHubImageProviders.NATURAL_STYLE_PRESETS || [];
        const applyNaturalStylePreset = (prompt) => {
            const slot = activeImageProviderConfig.value;
            if (slot) slot.customImageArtists = String(prompt || '');
        };
        const onActiveProtocolStyleChange = (style) => {
            const slot = activeImageProviderConfig.value;
            if (!slot) return;
            slot.style = style;
            slot.stylePresetExplicit = true;
        };
        const activeProtocolImageStyleOptions = computed(() => {
            const driver = activeImageProtocolDriver.value;
            const model = String(activeImageProviderConfig.value?.model || '');
            const isCustomSta1nSlot = String(settings.imageProviderId || '').startsWith('custom-') && driver === 'sta1n-nai';
            if ((driver === 'novelai' || driver === 'sd-webui' || isCustomSta1nSlot) && model.includes('nai-diffusion-5')) {
                return imageStyleOptions.filter(option => !v5UnsupportedImageStyles.has(option.value));
            }
            return imageStyleOptions;
        });
        const getImageModelName = (value) => (imageModelOptions.find(option => option.value === value)?.label
            || imageModelOptions[0].label).replace(/（[^）]*）$/, '');

        // --- Multi-provider image generation state ---
        const imageProviderKeys = reactive({ 'sta1n-nai': '' });
        const imageAssetStore = RPHubImageAssets?.createAssetStore?.({ dbName: 'RPHubDB', storeName: 'store' }) || null;
        const imageObjectUrlRegistry = RPHubImageAssets?.createObjectUrlRegistry?.() || {
            acquire: () => null, release: () => false, revokeAll: () => { }
        };
        const imageCacheStats = reactive({ count: 0, totalBytes: 0, orphanCount: 0 });
        const imageCacheBusy = ref(false);
        const formatImageCacheBytes = (bytes) => {
            const value = Number(bytes) || 0;
            if (value < 1024) return `${value} B`;
            if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
            if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(2)} MB`;
            return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
        };
        // Recently written asset IDs not yet flushed into persisted chat entries.
        const recentImageAssetIds = reactive(new Set());
        const lockedImageAssetStore = imageAssetStore ? {
            ...imageAssetStore,
            saveBlob: (blob, meta) => window.RPHubCloudBackup?.withImageAssetLock
                ? window.RPHubCloudBackup.withImageAssetLock('media', async () => {
                    const saved = await imageAssetStore.saveBlob(blob, meta);
                    if (saved?.assetId) { recentImageAssetIds.add(saved.assetId); setTimeout(() => recentImageAssetIds.delete(saved.assetId), 120000); }
                    return saved;
                })
                : imageAssetStore.saveBlob(blob, meta),
            saveBase64: (base64, mime, meta) => window.RPHubCloudBackup?.withImageAssetLock
                ? window.RPHubCloudBackup.withImageAssetLock('media', async () => {
                    const saved = await imageAssetStore.saveBase64(base64, mime, meta);
                    if (saved?.assetId) { recentImageAssetIds.add(saved.assetId); setTimeout(() => recentImageAssetIds.delete(saved.assetId), 120000); }
                    return saved;
                })
                : imageAssetStore.saveBase64(base64, mime, meta)
        } : null;
        const getLiveImageRefs = () => ({
            currentChat: chatHistory.value,
            characters: characters.value,
            activeBranches: storyBranches.value,
            activeSessions: storySessions.value,
            recentWrites: [...recentImageAssetIds].map(assetId => ({ assetId }))
        });
        const imageProviderKeyResolver = (providerId) => imageProviderKeys[providerId] || '';
        const imageGenerationService = RPHubImageGeneration.createImageGenerationService({
            providers: {
                PRESETS: RPHubImageProviders.PRESETS,
                get imageProviders() { return settings.imageProviders; }
            },
            keys: imageProviderKeyResolver,
            assets: lockedImageAssetStore,
            fetchImpl: window.RPHubApiClient?.fetchWithNativeFallback
        });
        window.RPHubImageService = { service: imageGenerationService, providers: RPHubImageProviders, keys: imageProviderKeys };

        const colab = window.RPHubColabImage.create({
            assets: lockedImageAssetStore, notify: (...args) => showToast(...args)
        });
        const colabDefault = computed(() => colab.ui.available && colab.ui.prefs.mode === 'colab');
        const forgetColabAccount = async () => {
            if (await showVueConfirmModal('在本机忘记 Google 账号',
                '下次使用 Colab 需要重新选账号。图片会保留。如需撤销 Google 授权，请在 Google 账号中管理连接。')) {
                await colab.forgetAccount();
            }
        };

        const getImageProviderSlot = (id) => settings.imageProviders[id] || {};
        const activeImageProviderConfig = computed({
            get: () => {
                if (!settings.imageProviders[settings.imageProviderId]) {
                    settings.imageProviders[settings.imageProviderId] = RPHubImageProviders.createDefaultProviderConfig(settings.imageProviderId);
                }
                return settings.imageProviders[settings.imageProviderId];
            },
            set: value => { settings.imageProviders[settings.imageProviderId] = value; }
        });
        const activeImageProvider = computed(() => activeImageProviderConfig.value);
        const isCustomImageProvider = computed(() => String(settings.imageProviderId || '').startsWith('custom-'));
        const activeImagePreset = computed(() => {
            const id = settings.imageProviderId || '';
            if (isCustomImageProvider.value) return RPHubImageProviders.PRESETS.custom;
            return RPHubImageProviders.PRESETS[id] || null;
        });
        const activeImageProtocolDriver = computed(() => isCustomImageProvider.value
            ? activeImageProviderConfig.value.driver
            : (activeImagePreset.value?.driver || settings.imageProviderId));
        const activeImageAllowedAuthTypes = computed(() => {
            const preset = activeImagePreset.value || {};
            const driverPreset = RPHubImageProviders.PRESETS[activeImageProtocolDriver.value] || {};
            if (Array.isArray(driverPreset.supportedAuthTypes) && driverPreset.supportedAuthTypes.length) return driverPreset.supportedAuthTypes;
            const slotAuth = activeImageProviderConfig.value?.supportedAuthTypes;
            if (Array.isArray(slotAuth) && slotAuth.length) return slotAuth;
            if (Array.isArray(preset.supportedAuthTypes) && preset.supportedAuthTypes.length) return preset.supportedAuthTypes;
            if (isCustomImageProvider.value || preset.driver === 'openai-images' || preset.driver === 'aihubmix') {
                return RPHubImageProviders.PRESETS.custom.supportedAuthTypes;
            }
            return ['none', 'bearer', 'api-key', 'basic'];
        });
        const showImageAuthFields = computed(() => {
            const driver = activeImageProtocolDriver.value;
            if (driver === 'sta1n-nai') return false;
            return driver === 'openai-images' || driver === 'aihubmix' || driver === 'sd-webui' || driver === 'comfyui' || driver === 'novelai';
        });
        const imageProviderSelectOptions = computed(() => {
            const presets = RPHubImageProviders.PRESETS || {};
            const opts = Object.values(presets)
                .filter(preset => preset && !preset.isTemplate)
                .map(preset => ({ value: preset.id, label: preset.name || preset.id }));
            for (const [id, cfg] of Object.entries(settings.imageProviders)) {
                if (String(id).startsWith('custom-')) opts.push({ value: id, label: cfg.name ? `${cfg.name}（自定义）` : '自定义' });
            }
            return opts;
        });
        const imageDriverOptions = Object.entries(RPHubImageProviders.DRIVER_LABELS || {})
            .map(([driverId, info]) => ({ value: driverId, label: `${info.label}（${driverId}）` }));
        const resolveImageProtocolDriverId = (providerId, slot) => {
            const custom = String(providerId || '').startsWith('custom-');
            const preset = RPHubImageProviders.PRESETS?.[providerId] || null;
            return custom
                ? String(slot?.driver || '').trim()
                : String(preset?.driver || slot?.driver || providerId || '').trim();
        };
        const supportsImageRefineProvider = (providerId, slot = settings.imageProviders?.[providerId]) => {
            const id = String(providerId || '').trim();
            if (!id || !slot) return false;
            const driverId = resolveImageProtocolDriverId(id, slot);
            if (!driverId) return false;
            if (driverId === 'comfyui') {
                return String(slot?.params?.workflowMode || 'custom').trim() === 'seedream-edit';
            }
            const driver = window.RPHubImageDrivers?.[driverId] || window.RPHubImageDrivers?.[id] || null;
            return Boolean(driver?.capabilities?.imageEdit);
        };
        const imageRefineProviderOptions = computed(() => [
            { value: '', label: '未选择' },
            ...imageProviderSelectOptions.value
        ]);
        const resolveImageRefineModel = (providerId, slot, model = settings.imageRefineModel) => {
            const override = String(model || '').trim();
            if (override) return override;
            const driverId = resolveImageProtocolDriverId(providerId, slot);
            if (driverId === 'comfyui' && String(slot?.params?.workflowMode || 'custom').trim() === 'seedream-edit') {
                return String(slot?.params?.seedreamModel || 'seedream 5.0 lite').trim() || 'seedream 5.0 lite';
            }
            return String(slot?.model || '').trim();
        };

        const imageRefineProviderId = computed(() => String(settings.imageRefineProviderId || '').trim());
        const imageRefineDefaultModelLabel = computed(() => {
            const id = imageRefineProviderId.value;
            const slot = settings.imageProviders?.[id];
            return id && slot ? resolveImageRefineModel(id, slot, '') : '';
        });
        const imageRefineProviderUnsupported = computed(() => {
            const id = imageRefineProviderId.value;
            return Boolean(id) && !supportsImageRefineProvider(id);
        });
        const onImageRefineProviderChange = (providerId) => {
            const id = String(providerId || '').trim();
            settings.imageRefineProviderId = id;
            if (RPHubImageProviders.PRESETS?.[id] && !settings.imageProviders[id]) {
                settings.imageProviders[id] = RPHubImageProviders.createDefaultProviderConfig(id);
            }
        };
        const imageRefineTriggerOptions = [
            { value: 'nsfw', label: '仅 NSFW 标签' },
            { value: 'always', label: '所有生图' }
        ];
        const comfyWorkflowModeOptions = [
            { value: 'custom', label: '自定义工作流 JSON' },
            { value: 'seedream-edit', label: '内置 Seedream 图生图' }
        ];
        const seedreamModelOptions = [
            { value: 'seedream 5.0 lite', label: 'seedream 5.0 lite（2K，推荐）' },
            { value: 'seedream 5.0 pro', label: 'seedream 5.0 pro（1K，更快）' }
        ];
        const allImageAuthTypeOptions = [
            ...(RPHubImageProviders.AUTH_TYPE_OPTIONS || [
                { value: 'bearer', label: 'Bearer Token（Authorization: Bearer）' },
                { value: 'api-key', label: 'API Key（X-API-Key）' },
                { value: 'basic', label: 'Basic Auth（用户名:密码）' },
                { value: 'none', label: '无鉴权（none）' }
            ])
        ];
        const imageAuthTypeOptions = computed(() => {
            const allowed = activeImageAllowedAuthTypes.value;
            return allImageAuthTypeOptions.filter(opt => allowed.includes(opt.value));
        });
        const showImageBaseUrlInput = computed(() => isCustomImageProvider.value
            || settings.imageProviderId === 'sd-webui' || settings.imageProviderId === 'comfyui'
            || activeImagePreset.value?.editableBaseUrl === true);
        const aihubmixEndpointModeOptions = [
            { value: 'unified', label: '统一接口 /ai/v1（默认）' },
            { value: 'openai-legacy', label: '兼容接口 /v1' }
        ];
        const imageModerationOptions = [
            { value: '', label: '默认（不传递）' },
            { value: 'auto', label: 'auto（标准审核）' },
            { value: 'low', label: 'low（放宽审核）' }
        ];
        const imageResolutionOptions = [
            { value: '1k', label: '1K（默认）' },
            { value: '2k', label: '2K' },
            { value: '4k', label: '4K' }
        ];
        const imagePromptOptimizeModelOptions = [
            { value: 'main', label: '聊天主模型' },
            { value: 'assist', label: '安科与回复建议模型' }
        ];
        const supportsGptImageApiMode = computed(() => {
            const driver = imageGenerationService.getDriver(activeImageProtocolDriver.value);
            return Boolean(driver?.isGptImageModel?.(activeImageProviderConfig.value?.model));
        });
        const gptImageApiModeOptions = [
            { value: 'images', label: '图片接口 /images/generations（默认）' },
            { value: 'responses', label: 'Responses API（需中转支持）' }
        ];
        const DALLE_IMAGE_MODEL_RE = /(?:^|[-_/.:])dall[-_]?e[-_]?[23](?![.\d])(?:[-_/.:]|$)/i;
        const FIXED_SIZE_IMAGE_MODEL_RE = /(?:^|[-_/.:])(?:dall[-_]?e[-_]?[23]|gpt[-_]?image[-_]?1(?:(?:\.5)|[-_]?mini)?)(?![.\d])(?:[-_/.:]|$)/i;
        const isDalleImageModel = computed(() => DALLE_IMAGE_MODEL_RE.test(String(activeImageProviderConfig.value?.model || '').trim()));
        const isFixedSizeImageModel = computed(() => FIXED_SIZE_IMAGE_MODEL_RE.test(String(activeImageProviderConfig.value?.model || '').trim()));
        const isImageResolutionDisabled = computed(() => activeImageProviderConfig.value?.size === 'auto' || isFixedSizeImageModel.value);
        const activeImageSizeOptions = computed(() => {
            if (activeImageProtocolDriver.value === 'openai-images' || activeImageProtocolDriver.value === 'aihubmix') {
                return [{ value: 'auto', label: 'auto（自动）' }, ...imageSizeOptions];
            }
            return imageSizeOptions;
        });
        const fetchedImageModels = ref([]);
        const fetchedImageModelOptions = computed(() => fetchedImageModels.value.map(id => ({ value: id, label: id })));
        const imageModelsLoading = ref(false);
        const imageTestLoading = ref(false);
        const imageTestPreviewUrl = ref('');
        const imageTestError = ref('');
        const customDomainKeyWarning = ref(false);
        // Monotonic tokens guard async provider probes/model lists/test runs against stale provider switches.
        // Epoch invalidates all operations on provider switch; per-kind seqs keep same-provider runs independent.
        let providerEpoch = 0;
        let imageProbeSeq = 0;
        let imageModelsSeq = 0;
        let imageTestSeq = 0;
        let activeProbeAbortController = null;
        let activeModelsAbortController = null;
        let activeTestAbortController = null;
        const customKeyBindingOrigins = new Map();
        const cancelImageProviderOperations = () => {
            providerEpoch += 1;
            imageProbeSeq += 1;
            imageModelsSeq += 1;
            imageTestSeq += 1;
            activeProbeAbortController?.abort();
            activeModelsAbortController?.abort();
            activeTestAbortController?.abort();
            activeProbeAbortController = null;
            activeModelsAbortController = null;
            activeTestAbortController = null;
            imageModelsLoading.value = false;
            imageTestLoading.value = false;
        };
        const getImageProviderRequestOrigins = (slot) => {
            const origins = new Set();
            try {
                const base = new URL(String(slot?.baseUrl || ''), window.location.href);
                if (base.protocol === 'http:' || base.protocol === 'https:') origins.add(base.origin);
            } catch (_) { /* invalid baseUrl */ }
            const override = String(slot?.params?.endpointOverride || '').trim();
            if (override) {
                try {
                    const resolved = new URL(override, origins.values().next().value || window.location.href);
                    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') origins.add(resolved.origin);
                } catch (_) { /* invalid override */ }
            }
            return origins;
        };
        const isSameOriginSet = (a, b) => a.size === b.size && [...a].every(value => b.has(value));
        const isImageKeyOriginBoundProvider = (providerId) => String(providerId || '').startsWith('custom-')
            || providerId === 'sd-webui' || providerId === 'comfyui';
        const rememberCustomKeyBindingOrigin = (providerId, slot) => {
            if (!isImageKeyOriginBoundProvider(providerId)) return;
            const key = String(imageProviderKeys[providerId] || '').trim();
            const orgKey = String(slot?.params?.comfyOrgApiKey || '').trim();
            if (key || orgKey) customKeyBindingOrigins.set(providerId, { key, orgKey, origins: getImageProviderRequestOrigins(slot) });
            else customKeyBindingOrigins.delete(providerId);
        };
        const revokeCustomKeyIfDomainChanged = (providerId) => {
            if (!isImageKeyOriginBoundProvider(providerId)) return false;
            const slot = settings.imageProviders[providerId];
            const bound = customKeyBindingOrigins.get(providerId);
            const currentKey = String(imageProviderKeys[providerId] || '').trim();
            const currentOrgKey = String(slot?.params?.comfyOrgApiKey || '').trim();
            if (!bound || (!currentKey && !currentOrgKey)) {
                if (currentKey || currentOrgKey) rememberCustomKeyBindingOrigin(providerId, slot);
                else customKeyBindingOrigins.delete(providerId);
                return false;
            }
            const keyMatches = Boolean(currentKey && bound.key === currentKey);
            const orgKeyMatches = Boolean(currentOrgKey && bound.orgKey === currentOrgKey);
            if (!keyMatches && !orgKeyMatches) {
                rememberCustomKeyBindingOrigin(providerId, slot);
                return false;
            }
            if (isSameOriginSet(bound.origins, getImageProviderRequestOrigins(slot))) return false;
            let clearedKey = false;
            if (keyMatches) {
                imageProviderKeys[providerId] = '';
                clearedKey = true;
            }
            if (orgKeyMatches && slot?.params) {
                delete slot.params.comfyOrgApiKey;
            }
            customKeyBindingOrigins.delete(providerId);
            customDomainKeyWarning.value = providerId === settings.imageProviderId;
            if (clearedKey) {
                clearTimeout(imageKeysSaveTimer);
                imageKeysSaveTimer = null;
                saveImageProviderKeysNow().catch(error => console.error('Clear changed-domain key failed:', error));
            }
            return true;
        };

        const activeImageProviderKey = computed({
            get: () => imageProviderKeys[settings.imageProviderId] || '',
            set: value => {
                const id = settings.imageProviderId;
                imageProviderKeys[id] = String(value || '');
                rememberCustomKeyBindingOrigin(id, settings.imageProviders[id]);
                if (id === 'sta1n-nai') fetchQuota();
            }
        });

        const ensureActiveImageProviderSlot = () => {
            const id = settings.imageProviderId || 'sta1n-nai';
            if (!settings.imageProviders[id]) {
                settings.imageProviders[id] = RPHubImageProviders.createDefaultProviderConfig(id);
            }
            const slot = settings.imageProviders[id];
            if (!slot.params || typeof slot.params !== 'object' || Array.isArray(slot.params)) slot.params = {};
            if (!(id in imageProviderKeys)) imageProviderKeys[id] = '';
            return slot;
        };

        watch(() => settings.imageProviderId, id => {
            if (!id) return;
            ensureActiveImageProviderSlot();
        }, { flush: 'sync' });

        const revokeImageTestPreviewUrl = () => {
            if (imageTestPreviewUrl.value && String(imageTestPreviewUrl.value).startsWith('blob:')) {
                try { URL.revokeObjectURL(imageTestPreviewUrl.value); } catch (_) { }
            }
            imageTestPreviewUrl.value = '';
        };

        const onImageProviderSelectChange = (id) => {
            if (!id) return;
            cancelImageProviderOperations();
            revokeImageTestPreviewUrl();
            if (id === 'custom') {
                addCustomImageProvider();
                return;
            }
            if (!settings.imageProviders[id]) settings.imageProviders[id] = RPHubImageProviders.createDefaultProviderConfig(id);
            settings.imageProviderId = id;
            ensureActiveImageProviderSlot();
            rememberCustomKeyBindingOrigin(id, settings.imageProviders[id]);
            fetchedImageModels.value = [];
            customDomainKeyWarning.value = false;
            imageTestError.value = '';
            imageGenStatus.value = 'unknown';
            checkImageGenStatus();
            if (id === 'sta1n-nai') fetchQuota();
        };

        const addCustomImageProvider = () => {
            cancelImageProviderOperations();
            revokeImageTestPreviewUrl();
            const id = RPHubImageProviders.createCustomProviderId();
            settings.imageProviders[id] = RPHubImageProviders.createDefaultProviderConfig(id, {
                name: `自定义站点 ${Object.keys(settings.imageProviders).filter(k => k.startsWith('custom-')).length + 1}`
            });
            imageProviderKeys[id] = '';
            settings.imageProviderId = id;
            ensureActiveImageProviderSlot();
            fetchedImageModels.value = [];
            customDomainKeyWarning.value = false;
            imageGenStatus.value = 'unknown';
        };

        const deleteActiveCustomImageProvider = () => {
            if (!isCustomImageProvider.value) return;
            cancelImageProviderOperations();
            const id = settings.imageProviderId;
            delete settings.imageProviders[id];
            delete imageProviderKeys[id];
            customKeyBindingOrigins.delete(id);
            saveImageProviderKeysNow().catch(() => { });
            settings.imageProviderId = 'sta1n-nai';
            ensureActiveImageProviderSlot();
            onImageProviderSelectChange('sta1n-nai');
        };

        const invalidateFetchedImageModels = () => {
            imageModelsSeq += 1;
            activeModelsAbortController?.abort();
            activeModelsAbortController = null;
            imageModelsLoading.value = false;
            fetchedImageModels.value = [];
        };

        const onCustomDriverChange = (nextDriver) => {
            const slot = ensureActiveImageProviderSlot();
            slot.driver = nextDriver;
            if (nextDriver !== 'openai-images' && nextDriver !== 'aihubmix'
                && String(slot.size || '').trim().toLowerCase() === 'auto') {
                slot.size = '竖图';
            }
            invalidateFetchedImageModels();
        };

        const onCustomBaseUrlChange = (event) => {
            const id = settings.imageProviderId;
            invalidateFetchedImageModels();
            if (revokeCustomKeyIfDomainChanged(id)) {
                showToast('站点域名已变更，旧凭据已停用，请为新站点重新输入', 'warning');
            } else if (String(imageProviderKeys[id] || '').trim() || String(settings.imageProviders[id]?.params?.comfyOrgApiKey || '').trim()) {
                customDomainKeyWarning.value = true;
            }
            if (event?.target) event.target.dataset.domainChanged = '1';
        };

        const onAihubmixEndpointModeChange = (mode) => {
            const slot = ensureActiveImageProviderSlot();
            slot.params.endpointMode = mode;
            slot.baseUrl = mode === 'openai-legacy' ? 'https://aihubmix.com/v1' : 'https://aihubmix.com/ai/v1';
            invalidateFetchedImageModels();
        };

        const updateImageProviderParam = (key, value) => {
            const providerId = settings.imageProviderId;
            const slot = ensureActiveImageProviderSlot();
            if ((key === 'endpointOverride' || key === 'negativePrompt' || key === 'moderation' || key === 'comfyOrgApiKey') && !String(value || '').trim()) {
                delete slot.params[key];
            } else if (key === 'resolution' && (!String(value || '').trim() || String(value).trim().toLowerCase() === '1k')) {
                delete slot.params[key];
            } else {
                slot.params[key] = value;
            }
            if (key === 'comfyOrgApiKey') {
                rememberCustomKeyBindingOrigin(providerId, slot);
            }
            if (key === 'endpointOverride' && revokeCustomKeyIfDomainChanged(providerId)) {
                showToast('端点覆盖域名已变更，旧凭据已停用，请重新输入', 'warning');
            }
        };

        const buildImageSnapshot = (providerId = settings.imageProviderId) => {
            const slot = { ...(settings.imageProviders[providerId] || {}) };
            slot.params = { ...(slot.params || {}) };
            return {
                ...slot,
                key: imageProviderKeys[providerId] || ''
            };
        };

        const probeActiveImageProvider = async (notifyToast = false) => {
            activeProbeAbortController?.abort();
            const controller = new AbortController();
            activeProbeAbortController = controller;
            const requestId = ++imageProbeSeq;
            const epoch = providerEpoch;
            const providerId = settings.imageProviderId;
            ensureActiveImageProviderSlot();
            const snapshot = buildImageSnapshot(providerId);
            const isCurrent = () => requestId === imageProbeSeq && epoch === providerEpoch
                && !controller.signal.aborted && settings.imageProviderId === providerId;
            imageGenStatus.value = 'checking';
            const startTime = performance.now();
            let probeAuthUnverified = false;
            try {
                const result = await imageGenerationService.probe(providerId, { snapshot, signal: controller.signal });
                if (!isCurrent()) return;
                if (result && result.ok === false) throw new Error(result.message || result.error || '连接失败');
                probeAuthUnverified = Boolean(result && result.authVerified === false);
                imageGenStatus.value = probeAuthUnverified ? 'reachable' : 'connected';
                imageGenLatency.value = Math.round(performance.now() - startTime);
            } catch (error) {
                if (!isCurrent()) return;
                imageGenStatus.value = 'error';
            }
            if (isCurrent() && notifyToast) {
                if (imageGenStatus.value === 'reachable') {
                    showToast('生图服务可达，但鉴权尚未验证', 'warning');
                } else {
                    showToast(imageGenStatus.value === 'connected' ? '生图服务连接正常' : '生图服务连接失败', imageGenStatus.value === 'connected' ? 'success' : 'error');
                }
            }
        };

        const fetchActiveImageModels = async () => {
            if (imageModelsLoading.value) return;
            activeModelsAbortController?.abort();
            const controller = new AbortController();
            activeModelsAbortController = controller;
            const requestId = ++imageModelsSeq;
            const epoch = providerEpoch;
            const providerId = settings.imageProviderId;
            ensureActiveImageProviderSlot();
            const snapshot = buildImageSnapshot(providerId);
            const startDriver = String(snapshot.driver || '');
            const startBaseUrl = String(snapshot.baseUrl || '').trim();
            const isCurrent = () => {
                if (requestId !== imageModelsSeq || epoch !== providerEpoch
                    || controller.signal.aborted || settings.imageProviderId !== providerId) return false;
                const currentSlot = settings.imageProviders[providerId];
                if (!currentSlot) return false;
                return String(currentSlot.driver || '') === startDriver
                    && String(currentSlot.baseUrl || '').trim() === startBaseUrl;
            };
            imageModelsLoading.value = true;
            try {
                const result = await imageGenerationService.listModels(providerId, { snapshot, signal: controller.signal });
                if (!isCurrent()) return;
                if (result?.supported === false) {
                    showToast('当前协议不支持获取模型列表，请手动输入模型 ID', 'warning');
                } else {
                    const rawModels = Array.isArray(result?.models) ? result.models : [];
                    const shouldFilter = activeImageProtocolDriver.value === 'openai-images'
                        || activeImageProtocolDriver.value === 'aihubmix';
                    if (shouldFilter && rawModels.length) {
                        const filtered = RPHubImageProviders.filterImageModelIds
                            ? RPHubImageProviders.filterImageModelIds(rawModels)
                            : rawModels;
                        if (filtered.length) {
                            fetchedImageModels.value = filtered;
                            const hiddenCount = rawModels.length - filtered.length;
                            showToast(hiddenCount > 0
                                ? `获取到 ${filtered.length} 个生图模型（已过滤 ${hiddenCount} 个非生图模型）`
                                : `获取到 ${filtered.length} 个生图模型`, 'success');
                        } else {
                            fetchedImageModels.value = rawModels;
                            showToast(`未识别到常见生图模型，已保留全部 ${rawModels.length} 个模型`, 'warning');
                        }
                    } else {
                        fetchedImageModels.value = rawModels;
                        showToast(fetchedImageModels.value.length ? `获取到 ${fetchedImageModels.value.length} 个模型` : '未获取到可用模型', fetchedImageModels.value.length ? 'success' : 'warning');
                    }
                }
            } catch (error) {
                if (!isCurrent() || error?.name === 'AbortError') return;
                showToast('获取模型失败：' + RPHubImageGeneration.sanitizeError(error, [snapshot.key]), 'error', 5000);
            } finally {
                if (activeModelsAbortController === controller) {
                    activeModelsAbortController = null;
                    imageModelsLoading.value = false;
                }
            }
        };

        const testActiveImageProvider = async () => {
            if (imageTestLoading.value) return;
            const providerId = settings.imageProviderId;
            const currentSlot = ensureActiveImageProviderSlot();
            if (activeImageProtocolDriver.value === 'comfyui' && String(currentSlot.params?.workflowMode || 'custom').trim() === 'seedream-edit') {
                const msg = '内置 Seedream 图生图模式需要参考图，仅用于「两段式图生图精修」；如需验证服务可用性，请使用「测试连接」。';
                imageTestError.value = msg;
                showToast(msg, 'warning', 5000);
                return;
            }
            const confirmed = await showVueConfirmModal('测试生图', '测试生图会向当前生图服务商提交一次真实请求，可能产生费用。确定继续吗？');
            if (!confirmed || settings.imageProviderId !== providerId) return;
            activeTestAbortController?.abort();
            const controller = new AbortController();
            activeTestAbortController = controller;
            const requestId = ++imageTestSeq;
            const epoch = providerEpoch;
            const isCurrent = () => requestId === imageTestSeq && epoch === providerEpoch
                && !controller.signal.aborted && settings.imageProviderId === providerId;
            imageTestLoading.value = true;
            imageTestError.value = '';
            revokeImageTestPreviewUrl();
            const slot = ensureActiveImageProviderSlot();
            try {
                const record = await imageGenerationService.generate({
                    purpose: 'test',
                    providerId,
                    persistAsset: false,
                    snapshot: buildImageSnapshot(providerId),
                    prompt: '1girl, solo, looking at viewer, simple background',
                    tag: '1girl, solo, looking at viewer, simple background',
                    model: slot.model,
                    size: slot.size || slot.defaultSize,
                    negativePrompt: slot.params?.negativePrompt || slot.params?.negative_prompt || undefined,
                    seed: slot.params?.seed,
                    customArtists: RPHubImageProviders.resolveImageSlotCustomArtists(providerId, slot, settings.customImageArtists),
                    signal: controller.signal,
                    fresh: true,
                    pollIntervalMs: 150
                });
                if (!isCurrent()) return;
                if (record.status !== 'done') {
                    imageTestError.value = record.error || '生成失败';
                    showToast('测试生图失败：' + imageTestError.value, 'error', 5000);
                    return;
                }
                if (record.blob) imageTestPreviewUrl.value = URL.createObjectURL(record.blob);
                else imageTestPreviewUrl.value = record.imageUrl || record.displayUrl || '';
                const apiLabel = {
                    responses: '（Responses API）',
                    'images-fallback': '（Responses 不受支持，已回退至图片接口）',
                    images: '（图片接口）'
                }[record.apiMode] || '';
                showToast('测试生图成功' + apiLabel + (record.warning ? '（本地缓存提示：' + record.warning + '）' : ''), 'success');
            } finally {
                if (activeTestAbortController === controller) {
                    activeTestAbortController = null;
                    imageTestLoading.value = false;
                }
            }
        };
        const normalizeFontSize = (value) => {
            const size = Number(value);
            return Number.isFinite(size) ? Math.max(fontSizeRange.min, Math.min(fontSizeRange.max, Math.round(size))) : 16;
        };

        const showApiProviderSelector = ref(false);
        const customApiProviderOption = {
            id: 'custom',
            name: '自定义',
            apiUrl: '',
            icon: ''
        };
        const customApiProviderOptions = [customApiProviderOption];
        const modelProviders = [...apiProviderOptions, ...customApiProviderOptions];
        const isCustomApiProviderId = (id) => id === 'custom';
        const normalizeApiProviderUrl = (url) => String(url || '').replace(/\/+$/, '').toLowerCase();
        const getApiProviderById = (id) => apiProviderOptions.find(provider => provider.id === id);
        const getApiProviderByUrl = (url) => {
            const currentUrl = normalizeApiProviderUrl(url);
            if (currentUrl === 'https://sta1n.ai/v1') return getApiProviderById('sta1n');
            return apiProviderOptions.find(provider => normalizeApiProviderUrl(provider.apiUrl) === currentUrl);
        };
        const syncCurrentApiKeyToProvider = () => {
            const providerId = settings.apiProviderId;
            settings.apiProviderKeys[providerId] = settings.apiKey || '';
            if (isCustomApiProviderId(providerId)) {
                settings.customApiUrl = settings.apiUrl || '';
            }
        };
        const normalizeApiProviderSettings = (savedSettings = settings) => {
            if (!settings.apiProviderKeys || typeof settings.apiProviderKeys !== 'object' || Array.isArray(settings.apiProviderKeys)) {
                settings.apiProviderKeys = {};
            }
            // 将旧的当前自定义2配置并入唯一的自定义入口。
            if (settings.apiProviderId === 'custom2') {
                settings.apiProviderId = 'custom';
                settings.customApiUrl = savedSettings.customApiUrl2 || settings.apiUrl || '';
                settings.apiProviderKeys.custom = settings.apiKey || settings.apiProviderKeys.custom2 || '';
            }
            delete settings.apiProviderKeys.custom2;
            modelProviders.forEach(provider => {
                if (typeof settings.apiProviderKeys[provider.id] !== 'string') {
                    settings.apiProviderKeys[provider.id] = '';
                }
            });

            let provider = getApiProviderById(settings.apiProviderId);
            if (!provider && !isCustomApiProviderId(settings.apiProviderId)) {
                provider = getApiProviderByUrl(settings.apiUrl);
                settings.apiProviderId = provider?.id || DEFAULT_API_PROVIDER_ID;
            }
            if (isCustomApiProviderId(settings.apiProviderId)) {
                settings.customApiUrl = settings.customApiUrl || settings.apiUrl || '';
                settings.apiUrl = settings.customApiUrl;
            } else {
                provider = getApiProviderById(settings.apiProviderId) || getApiProviderById(DEFAULT_API_PROVIDER_ID);
                settings.apiProviderId = provider.id;
                settings.apiUrl = provider.apiUrl;
            }

            if (settings.apiKey && !settings.apiProviderKeys[settings.apiProviderId]) {
                settings.apiProviderKeys[settings.apiProviderId] = settings.apiKey;
            }
            settings.apiKey = settings.apiProviderKeys[settings.apiProviderId] || '';
        };
        const selectedApiProvider = computed(() => {
            if (isCustomApiProviderId(settings.apiProviderId)) return customApiProviderOption;
            const selectedProvider = getApiProviderById(settings.apiProviderId);
            if (selectedProvider) return selectedProvider;
            return getApiProviderByUrl(settings.apiUrl) || customApiProviderOption;
        });
        const isCustomApiProvider = computed(() => isCustomApiProviderId(selectedApiProvider.value.id));
        const selectApiProvider = (provider) => {
            syncCurrentApiKeyToProvider();
            settings.apiProviderId = provider.id;
            settings.apiUrl = isCustomApiProviderId(provider.id)
                ? settings.customApiUrl || ''
                : provider.apiUrl;
            settings.apiKey = settings.apiProviderKeys[provider.id] || '';
            showApiProviderSelector.value = false;
        };
        normalizeApiProviderSettings();

        watch(() => settings.apiKey, (newKey) => {
            const providerId = settings.apiProviderId;
            if (settings.apiProviderKeys[providerId] !== (newKey || '')) {
                settings.apiProviderKeys[providerId] = newKey || '';
            }
        });

        watch(() => settings.apiUrl, (newUrl) => {
            if (isCustomApiProviderId(settings.apiProviderId)) {
                settings.customApiUrl = newUrl || '';
            }
        });

        const providerConnection = id => {
            const provider = modelProviders.find(item => item.id === id);
            if (!provider) return { apiUrl: '', apiKey: '' };
            if (id === settings.apiProviderId) return { apiUrl: settings.apiUrl, apiKey: settings.apiKey };
            return {
                apiUrl: isCustomApiProviderId(id) ? settings.customApiUrl : provider.apiUrl,
                apiKey: settings.apiProviderKeys[id] || ''
            };
        };
        const chatProviderId = computed(() => settings.chatProviderId || settings.apiProviderId);
        const workshopSelection = ref(null);
        const workshopModel = computed(() => workshopSelection.value || {
            providerId: chatProviderId.value, model: settings.model
        });
        const workshopConnection = computed(() => providerConnection(workshopModel.value.providerId));
        const modelRoutes = {
            model: { label: '聊天主模型', provider: 'chatProviderId', effort: 'reasoningEffort' },
            assistModel: { label: '安科与回复建议模型', provider: 'assistProviderId', effort: 'assistReasoningEffort' }
        };
        const modelProviderId = target => target !== 'model' && settings[target]
            ? settings[modelRoutes[target].provider] : chatProviderId.value;
        const resolveModel = target => {
            const route = modelRoutes[target];
            const providerId = modelProviderId(target);
            return {
                ...providerConnection(providerId), providerId,
                model: settings[target] || settings.model,
                reasoningEffort: settings[route.effort]
            };
        };

        const getGeneratorIframe = () => document.querySelector('iframe[src*="character/index.html"]');
        const isTrustedGeneratorEvent = (event) => {
            const iframe = getGeneratorIframe();
            if (!iframe || !event.source || event.source !== iframe.contentWindow) return false;
            const expectedOrigin = new URL(iframe.src, window.location.href).origin;
            if (expectedOrigin === 'null') return event.origin === 'null' || event.origin === 'file://' || event.origin === '';
            return event.origin === expectedOrigin;
        };
        const getGeneratorPostTargetOrigin = () => {
            const iframe = getGeneratorIframe();
            if (!iframe) return null;
            const expectedOrigin = new URL(iframe.src, window.location.href).origin;
            return expectedOrigin === 'null' ? 'file://' : expectedOrigin;
        };

        // Only non-sensitive image provider state is ever sent to the workshop iframe (never image API keys).
        const buildWorkshopImageProviderState = () => {
            if (colabDefault.value) {
                return {
                    type: 'IMAGE_PROVIDER_STATE',
                    state: {
                        providerId: 'colab', providerName: 'Colab 自部署', configured: colab.ui.ready,
                        supportsBalance: false, supportsStyles: false, model: colab.ui.model, modelLabel: colab.ui.model
                    }
                };
            }
            const id = settings.imageProviderId || 'sta1n-nai';
            const slot = settings.imageProviders[id] || {};
            const styleLabel = imageStyleOptions.find(option => option.value === (slot.style || settings.imageStyle))?.label;
            return {
                type: 'IMAGE_PROVIDER_STATE',
                state: {
                    providerId: id,
                    providerName: slot.name || RPHubImageProviders.PRESETS[id]?.name || '自定义',
                    configured: slot.authType === 'none' || Boolean(String(imageProviderKeys[id] || '').trim()),
                    supportsBalance: id === 'sta1n-nai',
                    supportsStyles: id === 'sta1n-nai',
                    driver: slot.driver || 'sta1n-nai',
                    model: slot.model || settings.imageModel,
                    modelLabel: getImageModelName(slot.model || settings.imageModel),
                    styleLabel: styleLabel || ''
                }
            };
        };

        const syncSettingsToGenerator = () => {
            const iframe = getGeneratorIframe();
            if (iframe && iframe.contentWindow) {
                try {
                    const syncData = {
                        type: 'SYNC_SETTINGS',
                        settings: {
                            ...workshopConnection.value, ...workshopModel.value
                        }
                    };
                    iframe.contentWindow.postMessage(syncData, '*');
                    iframe.contentWindow.postMessage(buildWorkshopImageProviderState(), '*');
                } catch (e) {
                    console.error('Settings sync failed:', e);
                }
            }
        };

        const workshopImageControllers = new Map();
        const workshopObjectUrls = new Map();
        const SIGNED_OR_QUERY_RE = /[?#]/;
        const resolveWorkshopPublicImageUrl = (value) => {
            if (typeof value !== 'string' || !value.trim()) return '';
            try {
                const url = new URL(value.trim());
                if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
                if (url.username || url.password) return '';
                for (const key of url.searchParams.keys()) {
                    if (/token|key|auth|secret|password|sign|credential|session|ticket/i.test(key)) return '';
                }
                // Protected task endpoints still require auth even after query params were stripped.
                if (/\/api\/jobs(?:\/[^/]+(?:\/content)?)?\/?$/i.test(url.pathname) || /\/generate\/?$/i.test(url.pathname)) return '';
                url.hash = '';
                return url.href;
            } catch (_) {
                return '';
            }
        };
        const handleWorkshopImageRequest = async (event) => {
            if (!isTrustedGeneratorEvent(event)) return;
            const { requestId } = event.data || {};
            if (typeof requestId !== 'string' || !/^[\w-]{1,80}$/.test(requestId)) return;
            const targetOrigin = event.origin === 'null' ? '*' : event.origin;
            const reply = payload => {
                try { event.source.postMessage({ type: 'IMAGE_GENERATE_RESULT', requestId, ...payload }, targetOrigin); }
                catch (error) { console.warn('Workshop image result reply failed:', error); }
            };
            // Cancel any previous request with the same ID, then start a fresh generation.
            workshopImageControllers.get(requestId)?.abort();
            const controller = new AbortController();
            workshopImageControllers.set(requestId, controller);
            try {
                const useColab = colabDefault.value;
                const providerId = useColab ? 'colab' : settings.imageProviderId;
                if (event.data.providerId && event.data.providerId !== providerId) {
                    reply({ status: 'failed', error: '生图方式已变更，请确认后重试' });
                    return;
                }
                const slot = settings.imageProviders[providerId] || {};
                const isSta1nNai = slot.driver === 'sta1n-nai';
                const customArtists = providerId === 'sta1n-nai'
                    ? (slot.customImageArtists ?? settings.customImageArtists ?? '')
                    : (slot.customImageArtists ?? '');
                const style = providerId === 'sta1n-nai'
                    ? (slot.style ?? settings.imageStyle ?? 'vertical')
                    : (slot.style ?? '');
                const record = useColab ? await colab.generate(colab.snapshot(), {
                    purpose: 'avatar', persistAsset: false, prompt: String(event.data.tag || ''),
                    fresh: Boolean(event.data.fresh), signal: controller.signal
                }) : await imageGenerationService.generate({
                    purpose: 'avatar',
                    providerId,
                    // Workshop avatars are saved as data URLs on the character card; do not leave orphan IDB blobs.
                    persistAsset: false,
                    prompt: String(event.data.tag || ''),
                    tag: String(event.data.tag || ''),
                    model: slot.model,
                    // Workshop avatar keeps fixed portrait dimensions instead of following chat image size.
                    size: isSta1nNai ? '竖图' : (slot.size || slot.defaultSize || '竖图'),
                    style,
                    customArtists,
                    customImageArtists: customArtists,
                    negativePrompt: slot.params?.negativePrompt || slot.params?.negative_prompt || undefined,
                    seed: slot.params?.seed,
                    snapshot: buildImageSnapshot(providerId),
                    fresh: Boolean(event.data.fresh),
                    signal: controller.signal
                });
                if (controller.signal.aborted) {
                    reply({ status: 'cancelled', error: '已取消' });
                    return;
                }
                if (record.status !== 'done') {
                    reply({ status: 'failed', error: RPHubImageGeneration.sanitizeError(record.error || '生图失败', [imageProviderKeys[settings.imageProviderId]]) });
                    return;
                }
                const payload = { status: 'done', providerId: record.providerId };
                if (record.blob) {
                    // Never send token-bearing displayUrl over postMessage; send blob/dataUrl or credential-free URL only.
                    payload.blob = record.blob;
                    try {
                        payload.dataUrl = await cardUtils.blobToDataUrl(record.blob);
                    } catch (_) { /* blob transfer still available */ }
                    reply(payload);
                } else {
                    // Only public, credential-free http(s) image URLs may cross postMessage; never send displayUrl
                    // or protected task endpoints (even with token stripped, they are still authenticated job URLs).
                    if (typeof record.dataUrl === 'string' && /^data:image\//i.test(record.dataUrl)) {
                        payload.dataUrl = record.dataUrl;
                        reply(payload);
                        return;
                    }
                    // When CORS blocked downloading a signed/query-authenticated URL, record.imageUrl may be the
                    // stripped fallback URL (and record.displayUrl carries the stripped query or original signed URL).
                    // Never return that de-signed URL as a public image link; fail so the workshop keeps its old avatar.
                    const fallbackUrl = typeof record.displayUrl === 'string' ? record.displayUrl : '';
                    const strippedSignedFallback = !record.blob
                        && (record.imageUrlStripped === true
                            || SIGNED_OR_QUERY_RE.test(record.imageUrl || '')
                            || SIGNED_OR_QUERY_RE.test(fallbackUrl));
                    const safeUrl = strippedSignedFallback ? '' : resolveWorkshopPublicImageUrl(record.imageUrl);
                    if (safeUrl) {
                        payload.imageUrl = safeUrl;
                        reply(payload);
                    } else {
                        reply({ status: 'failed', error: '图片数据不可读取（跨域受限且无可用图像数据），已保留原头像' });
                    }
                }
            } catch (error) {
                reply({ status: 'failed', error: RPHubImageGeneration.sanitizeError(error, [imageProviderKeys[settings.imageProviderId]]) });
            } finally {
                if (workshopImageControllers.get(requestId) === controller) workshopImageControllers.delete(requestId);
            }
        };

        let workshopImportPending = false;
        let squareImportPending = false;
        const getSquareFrame = () => document.querySelector(`iframe[src="${squareUrl.value}"]`);
        // The plaza follows RP-Hub's day/night theme while it is embedded here.
        const sendSquareTheme = (target = getSquareFrame()?.contentWindow) => target?.postMessage(
            { type: 'RPHUB_THEME', theme: document.documentElement.dataset.appTheme }, new URL(squareUrl.value).origin
        );
        window.addEventListener('rphub-theme-change', () => sendSquareTheme());
        // Each embedded page may only use its own message bridge.
        window.addEventListener('message', async (event) => {
            if (['RPH_FORUM_READY', 'RPH_FORUM_IMPORT_CARD', 'RPH_FORUM_THEME_REQUEST'].includes(event.data?.type)) {
                const iframe = getSquareFrame();
                if (!iframe || event.source !== iframe.contentWindow || event.origin !== new URL(squareUrl.value).origin) return;
                if (event.data.type === 'RPH_FORUM_THEME_REQUEST') {
                    sendSquareTheme(event.source);
                    return;
                }
                if (event.data.type === 'RPH_FORUM_READY') {
                    event.source.postMessage({ type: 'RPHUB_IMPORT_READY' }, event.origin);
                    return;
                }
                const { requestId, buffer } = event.data;
                if (typeof requestId !== 'string' || !/^[\w-]{1,80}$/.test(requestId)) return;
                const reply = (result) => event.source.postMessage({ type: 'RPHUB_IMPORT_RESULT', requestId, ...result }, event.origin);
                if (squareImportPending) {
                    reply({ error: '上一张角色卡仍在导入，请稍后再试' });
                    return;
                }
                squareImportPending = true;
                try {
                    if (!(buffer instanceof ArrayBuffer) || !buffer.byteLength || buffer.byteLength > 100 * 1024 * 1024) {
                        throw new Error('角色卡文件无效或超过 100 MB');
                    }
                    const { data } = cardUtils.parsePngCharacterData(buffer);
                    const source = data?.data || data;
                    if (!source || typeof source.name !== 'string' || !source.name.trim()) throw new Error('角色卡缺少有效名称');
                    const avatar = await cardUtils.blobToDataUrl(new Blob([buffer], { type: 'image/png' }));
                    const char = await importCharacterData(data, avatar, { activate: false });
                    try {
                        const index = characters.value.findIndex(item => item.uuid === char.uuid);
                        if (!await selectCharacter(index, false, { silent: true })) throw new Error('切换未完成');
                    } catch (error) {
                        console.error('Square character switch failed:', error);
                        throw new Error('角色卡已导入，但自动切换未完成，请在角色库手动选择，无需重复导入');
                    }
                    reply({ name: char.name });
                } catch (error) {
                    console.error('Square import failed:', error);
                    reply({ error: error.message || '导入失败，请重试' });
                } finally {
                    squareImportPending = false;
                }
                return;
            }

            if (event.data?.type === 'IMAGE_GENERATE_REQUEST') {
                if (!isTrustedGeneratorEvent(event)) return;
                handleWorkshopImageRequest(event);
                return;
            }
            if (event.data?.type === 'IMAGE_GENERATE_CANCEL') {
                if (!isTrustedGeneratorEvent(event)) return;
                const requestId = event.data.requestId;
                if (typeof requestId === 'string') workshopImageControllers.get(requestId)?.abort();
                return;
            }

            if (event.data?.type === 'WORKSHOP_READY' || event.data?.type === 'WORKSHOP_SELECT_MODEL') {
                if (event.source !== getGeneratorIframe()?.contentWindow) return;
                if (event.data.type === 'WORKSHOP_SELECT_MODEL') openModelSelector('workshopModel');
                else {
                    workshopSelection.value = null;
                    syncSettingsToGenerator();
                }
                return;
            }

            if (event.data?.type === 'WORKSHOP_IMPORT_AND_PLAY') {
                const iframe = document.querySelector('iframe[src*="character/index.html"]');
                if (!iframe || event.source !== iframe.contentWindow || workshopImportPending) return;
                workshopImportPending = true;
                try {
                    if (!event.data.card?.data || typeof event.data.card.data.name !== 'string' || !event.data.card.data.name.trim()) {
                        throw new Error('角色卡缺少名称，请先完善角色卡');
                    }
                    const char = await importCharacterData(event.data.card, event.data.avatar, { askImageGeneration: false });
                    if (currentCharacter.value?.uuid !== char.uuid || currentView.value !== 'chat') {
                        throw new Error('角色卡已导入，暂时未能进入对话，请从角色卡管理中打开');
                    }
                } catch (error) {
                    console.error('Workshop import failed:', error);
                    event.source.postMessage({ type: 'WORKSHOP_IMPORT_RESULT', error: error.message || '导入失败，请重试' }, '*');
                    showToast(error.message || '导入失败，请重试', 'error');
                } finally {
                    workshopImportPending = false;
                }
                return;
            }

            if (event.data?.type === 'REQUEST_RPHUB_API_SETTINGS') {
                const iframe = document.querySelector('iframe[src*="novel/index.html"]');
                if (event.source !== iframe?.contentWindow) return;

                const providers = [
                    ...apiProviderOptions.map(({ id, name, apiUrl, icon }) => ({ id, name, apiUrl, icon })),
                    ...customApiProviderOptions.map(({ id, name }) => ({
                        id,
                        name,
                        apiUrl: settings.customApiUrl || '',
                        icon: ''
                    }))
                ];
                event.source.postMessage({
                    type: 'RPHUB_API_SETTINGS',
                    requestId: event.data.requestId,
                    settings: {
                        apiProviderId: settings.apiProviderId,
                        apiProviderKeys: JSON.parse(JSON.stringify(settings.apiProviderKeys)),
                        apiKey: settings.apiKey,
                        customApiUrl: settings.customApiUrl
                    },
                    providers
                }, '*');
            }
        });

        watch(() => [workshopConnection.value, workshopModel.value.model], syncSettingsToGenerator);
        watch(() => [settings.imageProviderId, settings.imageProviders, imageProviderKeys[settings.imageProviderId], colabDefault.value, colab.ui.ready],
            () => {
                // If a custom provider's baseUrl or endpointOverride origin changes while a key is bound, drop the old key.
                for (const id of Object.keys(settings.imageProviders || {})) {
                    if (String(id).startsWith('custom-') || id === 'sd-webui' || id === 'comfyui') revokeCustomKeyIfDomainChanged(id);
                }
                const iframe = getGeneratorIframe();
                if (!iframe?.contentWindow) return;
                try { iframe.contentWindow.postMessage(buildWorkshopImageProviderState(), '*'); } catch (_) { }
            }, { deep: true });

        const isGeminiModel = computed(() => /gemini/i.test(String(settings.model || '')));
        const isTruncationEnabled = computed(() => isGeminiModel.value && settings.preventTruncation);
        const reasoningEffortOptions = [
            { value: 'none', label: '关闭' },
            { value: 'low', label: '低（Low）' },
            { value: 'medium', label: '中（Medium）' },
            { value: 'high', label: '高（High）' },
            { value: 'max', label: '最高（Max）' },
            { value: '', label: '默认' }
        ];
        const reasoningEffortSlider = computed({
            get: () => Math.max(0, reasoningEffortOptions.findIndex(option => option.value === settings.reasoningEffort)),
            set: index => { settings.reasoningEffort = reasoningEffortOptions[index]?.value || ''; }
        });
        const reasoningEffortLabel = computed(() => reasoningEffortOptions[reasoningEffortSlider.value].label);
        const normalizeModelSettings = () => {
            const modelId = value => typeof value === 'string' ? value.trim() : '';
            settings.model = [settings.model, settings.qualityModel, settings.balancedModel, settings.fastModel]
                .map(modelId).find(Boolean) || '';
            for (const [target, { provider, effort }] of Object.entries(modelRoutes)) {
                settings[target] = modelId(settings[target]);
                if (settings[provider] === 'custom2') settings[provider] = 'custom';
                if (!settings[target]) settings[provider] = '';
                else if (!settings[provider]) settings[provider] = settings.apiProviderId;
                if (settings[effort] === 'xhigh') settings[effort] = 'max';
                if (!reasoningEffortOptions.some(option => option.value === settings[effort])) {
                    settings[effort] = target === 'model' ? '' : 'none';
                }
            }
        };


        const characters = ref([]);
        const showAddCharacterMenu = ref(false);
        const currentCharacterIndex = ref(-1);
        const switchingCharacterIndex = ref(-1);

        const chatHistory = ref([]);
        const CHAT_RENDER_INITIAL_LIMIT = 20;
        const CHAT_RENDER_BATCH_SIZE = 10;
        const chatRenderLimit = ref(CHAT_RENDER_INITIAL_LIMIT);
        let isLoadingEarlierChatMessages = false;
        let isChatTopUnlockArmed = true;
        const lastActiveCharacterId = ref(null); // For persistence
        function hasActiveToolContinuationWork() {
            return !!(activeToolContinuationPending.value || (
                activeToolContinuationMessageId.value
                && isGenerating.value
            ));
        }

        const hasActiveToolInlineWork = computed(() => {
            if (activeToolHandoffPending.value || hasActiveToolContinuationWork() || activeToolQueueRunning.value) return true;
            if (!isGenerating.value) return false;
            return chatHistory.value.some(msg => (
                msg?.role === 'assistant'
                && Array.isArray(msg.toolCalls)
                && msg.toolCalls.some(toolCall => ['receiving', 'queued', 'running'].includes(toolCall?.status))
            ));
        });
        const isConversationBusy = computed(() => isGenerating.value || hasActiveToolInlineWork.value);

        const presets = ref([]);
        // 抗截断只临时停用 COT，不改写用户保存的开关状态。
        const isPresetEnabled = preset => preset.enabled !== false
            && (preset.name !== 'COT' || !isTruncationEnabled.value);
        const isStoryPanelsEnabled = computed(() => presets.value.some(preset => preset.name === BUILTIN_PRESETS.storyPanels.name
            && preset.enabled !== false && String(preset.content || '').trim()));
        const normalizePresetRole = (role) => (
            ['system', 'user', 'assistant'].includes(role) ? role : 'system'
        );
        const normalizePreset = (preset = {}) => ({
            ...preset,
            name: preset.name || 'New Preset',
            content: String(preset.content || ''),
            enabled: preset.enabled !== false,
            role: normalizePresetRole(preset.role || preset.presetRole || preset.type)
        });
        const syncBuiltinPreset = ({
            name,
            content,
            aliases = [],
            role,
            enabled = true,
            syncEnabled = false,
            before,
            after,
            move = false
        }) => {
            const names = new Set([name, ...aliases]);
            let index = presets.value.findIndex(preset => names.has(preset?.name));
            const preset = index === -1 ? { name, content, enabled } : presets.value[index];

            preset.name = name;
            preset.content = content;
            if (role) preset.role = role;
            if (syncEnabled) preset.enabled = enabled;

            if (index === -1 || move) {
                if (index !== -1) presets.value.splice(index, 1);
                const beforeIndex = before ? presets.value.findIndex(item => item?.name === before) : -1;
                const afterIndex = after ? presets.value.findIndex(item => item?.name === after) : -1;
                index = beforeIndex !== -1
                    ? beforeIndex
                    : afterIndex !== -1 ? afterIndex + 1 : presets.value.length;
                presets.value.splice(index, 0, normalizePreset(preset));
            }
            return preset;
        };
        const getPresetRoleLabel = (preset) => {
            const role = normalizePresetRole(preset?.role);
            return presetRoleOptions.find(option => option.value === role)?.label || '系统提示词';
        };
        const getPresetRoleDisplayLabel = (preset) => {
            const role = normalizePresetRole(preset?.role);
            return presetRoleDisplayLabels[role] || '系统';
        };
        const getPresetRoleBadgeClass = (preset) => {
            return `meta-badge--${normalizePresetRole(preset?.role)}`;
        };
        // 未命中时一次跳过整句，避免从每个字重新匹配到句尾。
        const blockedStyleSentencePattern = /[^。！？!?\n]*(?:不容置疑|(?:不易|难以)(?:察觉|觉察)|(?:微|几)不可察|一抹|弧度|生理性|微微泛|因为用力|像在|风箱|手术刀|上扬|带着一种|语气很平|声音很平|(?:指尖|指节|指关节)[^。！？!?\n]*(?:发白|泛白)|像(?:是)?[^。！？!?\n]*?[，,]\s*又像(?:是)?|不是[^。！？!?\n]*?(?:而是|就是|[，,]\s*(?:是|(?:更|倒|反倒)?像是)))[^。！？!?\n]*(?:[。！？!?]+[”’」』】）)]*(?:\*\*|__)?)?|([^。！？!?\n]+)/g;
        const standaloneWordCountSentencePattern = /(^|[。！？!?\n]+[”’」』】）)]*)[ \t]*(?:\*\*|__)?(?:\d+|[零〇一二两三四五六七八九十百千万]+)个字[^。！？!?\n]*(?:[。！？!?]+[”’」』】）)]*(?:\*\*|__)?)?/gm;
        const paleFingerClausePattern = /(?:^|[，,；;])[^，,。！？!?；;\n]*(?:指尖|指节|指关节)[^，,。！？!?；;\n]*(?:发白|泛白)[^，,。！？!?；;\n]*(?=$|[，,。！？!?；;\n])/gm;
        const blockedStyleClausePattern = /(?:^|[，,；;])[^，,。！？!?；;\n*_]*(?:微微泛|因为用力|像在|风箱|手术刀|上扬|带着一种)[^，,。！？!?；;\n*_]*(?=(?:\*\*|__)?[ \t]*(?:$|[，,。！？!?；;\n]))/gm;
        const blockedStyleWordPattern = /极其/g;
        const quotedDialoguePattern = /(“[\s\S]*?”|『[\s\S]*?』|"[\s\S]*?")/g;
        const standaloneRenderedContentPattern = /^(?:```|<!doctype\b|<\?xml\b|<html\b|<(?:head|body|style|script|template|svg|canvas|iframe|div|section|article|aside|header|footer|main|nav|form|table|ul|ol|pre|p|img)\b)/i;
        const isStandaloneRenderedContent = (text) => {
            let content = String(text || '').trimStart();
            // Skip each leading comment once; repeated regex matches can backtrack exponentially.
            while (content.startsWith('<!--')) {
                const end = content.indexOf('-->', 4);
                if (end < 0) return false;
                content = content.slice(end + 3).trimStart();
            }
            return standaloneRenderedContentPattern.test(content);
        };
        const loggedBlockedStyleFragments = new Set();
        const openStyleFilterMessageKey = ref('');
        const getStyleFilterMessageKey = (message, index) => String(message?.id || `message-${index}`);
        const isStyleFilterDetailsOpen = (message, index) => (
            openStyleFilterMessageKey.value === getStyleFilterMessageKey(message, index)
        );
        const toggleStyleFilterDetails = (message, index) => {
            const key = getStyleFilterMessageKey(message, index);
            openStyleFilterMessageKey.value = openStyleFilterMessageKey.value === key ? '' : key;
        };
        const normalizeStyleFilterHit = fragment => String(fragment || '')
            .trim()
            .replace(/^[，,；;]\s*/, '')
            .replace(/^(?:\*\*|__)/, '')
            .replace(/(?:\*\*|__)$/, '')
            .trim();
        const styleFilterHighlightPattern = /(?:不容置疑|(?:不易|难以)(?:察觉|觉察)|(?:微|几)不可察|一抹|弧度|生理性|微微泛|因为用力|像在|风箱|手术刀|上扬|带着一种|语气很平|声音很平|(?:\d+|[零〇一二两三四五六七八九十百千万]+)个字|指尖|指节|指关节|发白|泛白|不是|而是|就是|又像(?:是)?|(?:更|倒|反倒)?像是|极其)/g;
        const getStyleFilterHitSegments = fragment => {
            const text = String(fragment || '');
            const segments = [];
            let lastIndex = 0;
            for (const match of text.matchAll(styleFilterHighlightPattern)) {
                if (match.index > lastIndex) segments.push({ text: text.slice(lastIndex, match.index), matched: false });
                segments.push({ text: match[0], matched: true });
                lastIndex = match.index + match[0].length;
            }
            if (lastIndex < text.length) segments.push({ text: text.slice(lastIndex), matched: false });
            return segments.length ? segments : [{ text, matched: false }];
        };
        const filterBlockedStyleText = (text, { log = false, collect = null } = {}) => {
            const source = String(text || '');
            if (!settings.styleFilterEnabled) return source;
            if (isStandaloneRenderedContent(source)) return source;
            const removedFragments = [];
            const updateBlock = findUiTemplateUpdateBlock(source);
            const filterEnd = updateBlock?.index ?? source.length;
            const filtered = cardUtils.transformUnprotectedText(source.slice(0, filterEnd), part => part
                .split(quotedDialoguePattern)
                .map((fragment, index) => index % 2 ? fragment : fragment
                    .replace(standaloneWordCountSentencePattern, (match, prefix = '') => {
                        removedFragments.push(match.slice(prefix.length).trim());
                        return prefix;
                    })
                    .replace(blockedStyleSentencePattern, (match, keep) => {
                        if (keep) return keep;
                        removedFragments.push(match.trim());
                        return '';
                    })
                    .replace(paleFingerClausePattern, match => { removedFragments.push(match.trim()); return ''; })
                    .replace(blockedStyleClausePattern, match => { removedFragments.push(match.trim()); return ''; })
                    .replace(blockedStyleWordPattern, match => { removedFragments.push(match); return ''; })
                    .replace(/^[ \t]*[，,；;]+/gm, '')
                    .replace(/[，,；;]{2,}/g, marks => marks.at(-1))
                    .replace(/[，,；;]+([。！？!?])/g, '$1')
                    .replace(/[ \t]+\n/g, '\n')
                    .replace(/\n{3,}/g, '\n\n'))
                .join(''));
            if (Array.isArray(collect)) {
                collect.push(...removedFragments.map(normalizeStyleFilterHit).filter(Boolean));
            }
            if (log) {
                const newFragments = removedFragments.filter(fragment => fragment && !loggedBlockedStyleFragments.has(fragment));
                newFragments.forEach(fragment => loggedBlockedStyleFragments.add(fragment));
                if (newFragments.length) console.info(`[文风过滤] 已过滤 ${newFragments.length} 处`, newFragments);
            }
            return filtered + source.slice(filterEnd);
        };
        // 按原消息保留最近一次过滤结果，编辑或正则替换后按实际输入重算。切换会话时随原消息释放。
        const historyStyleCache = new WeakMap();
        const getStyleFilteredContent = (content, message) => {
            if (!settings.styleFilterEnabled) return content;
            const indexes = message?._sourceIndexes;
            const source = indexes?.length === 1 && chatHistory.value[indexes[0]];
            if (!source) return filterBlockedStyleText(content);
            const cached = historyStyleCache.get(source);
            if (cached?.content === content) return cached.result;
            const filtered = filterBlockedStyleText(content);
            const result = filtered === content ? content : filtered;
            historyStyleCache.set(source, { content, result });
            return result;
        };
        // 世界书和检索按实际读取的楼层过滤。组装提示词时用原始消息，替换总结后再过滤。
        const getHistoryContent = message => message.role === 'assistant'
            ? getStyleFilteredContent(message.content, message) : message.content;
        const buildConversationTurnSnapshot = (messages = chatHistory.value, options = {}) => (
            createConversationTurnSnapshot(messages, options)
        );

        const getConversationTurnAtIndex = (index) => {
            return getConversationTurnAtIndexFromSnapshot(buildConversationTurnSnapshot(), index);
        };

        const lastSelfIndex = computed(() => chatHistory.value.findLastIndex(message => message.isSelf));
        const latestDeletableMessageIndexes = computed(() => {
            let latestUserIndex = -1;
            for (let index = chatHistory.value.length - 1; index >= 0; index--) {
                if (chatHistory.value[index]?.role === 'user') {
                    latestUserIndex = index;
                    break;
                }
            }
            if (latestUserIndex < 0) return new Set();
            const indexes = new Set([latestUserIndex]);
            for (let index = latestUserIndex + 1; index < chatHistory.value.length; index++) {
                if (['assistant', 'system'].includes(chatHistory.value[index]?.role)) indexes.add(index);
            }
            return indexes;
        });
        const canDeleteMessage = (index) => latestDeletableMessageIndexes.value.has(index);

        const regexScripts = ref([]);
        const globalRegexScripts = ref([]);
        const LEGACY_USER_REGEX_NAME = 'Auto Replace {{user}}';
        const isLegacyUserRegex = (script) => (script?.name || script?.scriptName) === LEGACY_USER_REGEX_NAME;
        const removeLegacyUserRegex = () => {
            regexScripts.value = regexScripts.value.filter(script => !isLegacyUserRegex(script));
            globalRegexScripts.value = globalRegexScripts.value.filter(script => !isLegacyUserRegex(script));
            characters.value.forEach(character => {
                if (Array.isArray(character.regexScripts)) {
                    character.regexScripts = character.regexScripts.filter(script => !isLegacyUserRegex(script));
                }
            });
        };
        const globalWorldInfo = ref([]);
        const worldInfo = ref([]);
        const globalUiTemplates = ref([]);
        const recentGenerationTimes = ref([]);
        const currentWaitTime = ref('0.0');
        let waitTimer = null;
        // --- Memory System State ---
        const SUMMARY_EMBEDDING_BATCH_SIZE = 16;
        const SUMMARY_RECALL_LIMIT = 10;
        const SUMMARY_RECALL_MIN_SIMILARITY = 0.48;
        const CLASSIC_MEMORY_MIN_CONCURRENCY = 1;
        const CLASSIC_MEMORY_MAX_CONCURRENCY = 10;
        const CLASSIC_MEMORY_DEFAULT_CONCURRENCY = 5;
        const CLASSIC_SECONDARY_KEEP_TURNS = 25;
        const CLASSIC_SECONDARY_GROUP_SIZE = 5;
        const MEMORY_MODE_ENHANCED = 'enhanced';
        const MEMORY_MODE_CLASSIC = 'classic';
        const SUMMARY_KEEP_FLOORS_MIN = 10;
        // 50 楼约等于 25 轮，正好接上二次压缩的起点（25 轮以前）；再高会让被切开的合并总结与保留的原文重复。
        const SUMMARY_KEEP_FLOORS_MAX = 50;
        const SUMMARY_KEEP_FLOORS_DEFAULT = 20;
        const LIST_PAGE_SIZE = 10;
        const classicMemories = ref([]);
        const classicMemoryPage = ref(1);
        const memorySettings = reactive({
            enabled: false,
            mode: MEMORY_MODE_CLASSIC,
            embeddingModel: '',
            classicModel: '',
            summaryKeepFloors: SUMMARY_KEEP_FLOORS_DEFAULT,
            classicConcurrency: CLASSIC_MEMORY_DEFAULT_CONCURRENCY
        });
        const isClassicBatchExtracting = ref(false);
        const memoryBackfillProgress = ref({ status: 'idle', message: '', phase: '', stages: [] });
        const retryingClassicMemoryId = ref('');
        let _isApplyingCharacterScopedData = false;
        let _classicMemoriesLoaded = false;
        let _characterSwitchEpoch = 0;
        let _characterSwitchSavePromise = Promise.resolve();
        let _initComplete = false;

        // --- Active Tool System State ---
        const normalizeActiveToolAggressiveness = (value) => (
            ACTIVE_TOOL_AGGRESSIVENESS_OPTIONS.some(option => option.value === value)
                ? value
                : ACTIVE_TOOL_AGGRESSIVENESS_ADAPTIVE
        );
        const getActiveToolAggressiveness = () => {
            const normalized = normalizeActiveToolAggressiveness(settings.activeToolAggressiveness);
            if (settings.activeToolAggressiveness !== normalized) {
                settings.activeToolAggressiveness = normalized;
            }
            return normalized;
        };
        const getActiveToolAggressivenessLabel = () => (
            ACTIVE_TOOL_AGGRESSIVENESS_OPTIONS.find(option => option.value === getActiveToolAggressiveness())?.label || '自适应'
        );
        const getActiveToolLatestUserReminder = () => ACTIVE_TOOL_REMINDERS[getActiveToolAggressiveness()];
        const normalizeActiveToolAggressivenessSettings = () => {
            settings.activeToolAggressiveness = normalizeActiveToolAggressiveness(settings.activeToolAggressiveness);
            delete settings.activeToolAggressivenessVersion;
        };
        const activeTools = ref(getDefaultActiveToolDefinitions());

        const normalizeKeepFloors = (value, min, max, fallback) => {
            const floors = Number(value);
            if (!Number.isFinite(floors)) return fallback;
            return Math.max(min, Math.min(max, Math.round(floors / 2) * 2));
        };

        const normalizeClassicMemoryConcurrency = (value) => {
            const concurrency = Number(value);
            if (!Number.isFinite(concurrency)) return CLASSIC_MEMORY_DEFAULT_CONCURRENCY;
            return Math.max(CLASSIC_MEMORY_MIN_CONCURRENCY, Math.min(CLASSIC_MEMORY_MAX_CONCURRENCY, Math.round(concurrency)));
        };

        const normalizeMemorySettings = () => {
            if (!memorySettings.classicModel && memorySettings.model) {
                memorySettings.classicModel = String(memorySettings.model).trim();
            }
            const fields = new Set(['enabled', 'mode', 'embeddingModel', 'classicModel', 'summaryKeepFloors', 'classicConcurrency']);
            Object.keys(memorySettings).forEach(key => {
                if (!fields.has(key)) delete memorySettings[key];
            });
            // 只迁移旧模式选择，不读取旧分片。
            memorySettings.mode = [MEMORY_MODE_ENHANCED, 'vector'].includes(memorySettings.mode)
                ? MEMORY_MODE_ENHANCED : MEMORY_MODE_CLASSIC;
            memorySettings.classicModel = String(memorySettings.classicModel || '').trim();
            memorySettings.embeddingModel = String(memorySettings.embeddingModel || '').trim();
            memorySettings.summaryKeepFloors = normalizeKeepFloors(
                memorySettings.summaryKeepFloors,
                SUMMARY_KEEP_FLOORS_MIN,
                SUMMARY_KEEP_FLOORS_MAX,
                SUMMARY_KEEP_FLOORS_DEFAULT
            );
            memorySettings.classicConcurrency = normalizeClassicMemoryConcurrency(memorySettings.classicConcurrency);
        };

        const normalizeActiveToolCallName = (value) => {
            const raw = String(value || '').trim();
            const matched = raw.match(/^<\s*([^:\s>]+)\s*:/);
            const source = matched ? matched[1] : raw;
            return source
                .replace(/[<>：:]/g, '')
                .replace(/\s+/g, '_')
                .trim() || 'tool_grep';
        };

        const normalizeActiveToolBaseCallName = (value) => normalizeActiveToolCallName(value)
            .replace(/_(?:add|cover)$/i, '');

        const getActiveToolResultCountMin = () => ACTIVE_TOOL_MIN_RESULT_COUNT;

        const getActiveToolResultCountMax = () => ACTIVE_TOOL_MAX_RESULT_COUNT;

        const normalizeActiveTool = (tool = {}) => {
            const resultCount = Number(tool.resultCount);
            const rawCallName = normalizeActiveToolBaseCallName(tool.callName || tool.callPattern || 'tool_grep');
            const isLegacyWebTool = rawCallName === 'tool_web'
                || ['web_search', 'tavily', 'tavily_search'].includes(tool.type)
                || ['tool_web', 'tool_web_add', 'tool_web_cover'].includes(tool.id)
                || /tavily|联网搜索/i.test(String(tool.name || ''));
            const callName = isLegacyWebTool ? 'tool_web' : rawCallName;
            const defaultTool = getDefaultActiveToolDefinitions()
                .find(item => item.id === (isLegacyWebTool ? 'tool_web' : tool.id) || item.callName === callName);
            if (!defaultTool) return null;
            const fallback = defaultTool;
            if (fallback.type === ACTIVE_TOOL_RANDOM_TYPE) return { ...fallback, enabled: tool.enabled !== false };
            const normalizedCallName = fallback.callName;
            const resultCountVersion = Number(tool.resultCountVersion) || 1;
            const normalizedType = fallback.type;
            const countMin = getActiveToolResultCountMin();
            const countMax = getActiveToolResultCountMax();
            let normalizedResultCount = Number.isFinite(resultCount)
                ? Math.max(countMin, Math.min(countMax, Math.round(resultCount)))
                : (fallback.resultCount || ACTIVE_TOOL_DEFAULT_RESULT_COUNT);
            if (resultCountVersion < ACTIVE_TOOL_RESULT_COUNT_VERSION
                && normalizedType !== ACTIVE_TOOL_WEB_TYPE
                && (!Number.isFinite(resultCount) || Math.round(resultCount) <= ACTIVE_TOOL_MIN_RESULT_COUNT || Math.round(resultCount) === 10)) {
                normalizedResultCount = ACTIVE_TOOL_DEFAULT_RESULT_COUNT;
            }
            const normalized = {
                id: fallback.id,
                name: fallback.name,
                enabled: tool.enabled !== false,
                type: normalizedType,
                callName: normalizedCallName,
                resultCount: normalizedResultCount,
                resultCountVersion: ACTIVE_TOOL_RESULT_COUNT_VERSION,
                description: fallback.description,
                displayDescription: fallback.displayDescription
            };
            if (normalizedType === ACTIVE_TOOL_WEB_TYPE) {
                normalized.tavilyApiKey = String(tool.tavilyApiKey || tool.apiKey || fallback.tavilyApiKey || '').trim();
            }
            return normalized;
        };

        const normalizeActiveTools = (items = activeTools.value) => {
            const normalized = [];
            (Array.isArray(items) ? items : [])
                .map(normalizeActiveTool)
                .filter(tool => tool)
                .forEach(tool => {
                    const duplicateIndex = normalized.findIndex(item => item.id === tool.id || item.callName === tool.callName);
                    if (duplicateIndex >= 0) {
                        normalized[duplicateIndex] = {
                            ...normalized[duplicateIndex],
                            enabled: normalized[duplicateIndex].enabled || tool.enabled
                        };
                        return;
                    }
                    normalized.push(tool);
                });
            getDefaultActiveToolDefinitions().forEach(defaultTool => {
                const hasDefaultTool = normalized.some(tool => tool.id === defaultTool.id || tool.callName === defaultTool.callName);
                if (!hasDefaultTool) normalized.push(defaultTool);
            });
            if (JSON.stringify(activeTools.value) !== JSON.stringify(normalized)) {
                activeTools.value = normalized;
            }
            return normalized;
        };

        const estimatedGenerationTime = computed(() => {
            if (recentGenerationTimes.value.length === 0) return null;
            const total = recentGenerationTimes.value.reduce((sum, item) => {
                // Compatibility: handle both number and object
                const duration = typeof item === 'number' ? item : item.duration;
                return sum + duration;
            }, 0);
            return (total / recentGenerationTimes.value.length / 1000).toFixed(1);
        });

        const showWorldInfoSettings = ref(false);
        const showMemorySettings = ref(false);
        const settingsHelpTopic = ref('');
        const showActiveToolSettings = ref(false);
        const showUiTemplateSettings = ref(false);
        const worldInfoSettings = reactive({
            scanDepth: 2,
            maxDepth: 0,
        });

        // Editing States
        const editingCharacter = reactive({ id: undefined, data: {} });
        const editorTab = ref('basic'); // 'basic', 'description', 'personality', 'first_mes'
        const isBatchDeleteMode = ref(false);
        const characterGridView = ref(false);
        const characterDeck = ref(null);
        const useCharacterDeck = computed(() => !isBatchDeleteMode.value && !characterGridView.value);
        const selectedCharacterIndices = ref(new Set());
        const editingPreset = reactive({ id: undefined, data: {} });
        const editingUiTemplate = reactive({ id: undefined, data: {}, tab: 'history' });
        const editingRegex = reactive({ id: undefined, data: {} });
        const editingWorldInfo = reactive({ id: undefined, data: {} });
        const worldInfoKeysText = ref('');
        const editingActiveTool = reactive({ id: undefined, data: {} });

        const showContextViewerModal = ref(false);
        const showSessionManagerModal = ref(false);
        const showSessionNameEditor = ref(false);
        const sessionNameDraft = ref('');
        const storySessions = ref([]);
        const activeStorySessionId = ref(STORY_SESSION_MAIN_ID);
        const selectedStorySessionId = ref(STORY_SESSION_MAIN_ID);
        const storySessionSwitching = ref(false);
        const switchingConversation = computed(() => storySessionSwitching.value || switchingCharacterIndex.value !== -1);
        const showStoryBranchModal = ref(false);
        const showStoryBranchNameEditor = ref(false);
        const storyBranchNameDraft = ref('');
        const storyBranches = ref([]);
        const activeStoryBranchId = ref('main');
        // Both operations replace the same chat, memory and template state.
        const storyBranchSwitching = storySessionSwitching;
        const selectedStoryBranchId = ref('main');
        const storyRouteMapDragging = ref(false);
        let storyRouteDragState = null;
        let suppressStoryRouteNodeClick = false;
        const lastContextMessages = Vue.shallowRef([]);
        const lastTriggeredWorldInfos = ref([]);
        const lastContextTotalLength = computed(() => lastContextMessages.value.reduce(
            (total, message) => total + String(message?.content || '').length,
            0
        ));
        const CHARACTER_SCOPED_STORAGE_NAMES = ['chat', 'classic_memories', 'branches', 'sessions'];
        const {
            clearTokenUsageHistory,
            displayedTokenUsageHistory,
            filteredTokenUsageHistory,
            formatTokenAggregate,
            formatLatestTokenCount,
            formatTokenCount,
            formatTokenUsageTime,
            getTokenUsageCategory,
            getUncachedInputTokens,
            recordApiUsage,
            showTokenUsageTimeFilter,
            tokenUsageFilter,
            tokenUsageHistory,
            tokenUsagePage,
            tokenUsagePageCount,
            tokenUsageStats,
            tokenUsageTimeFilter,
            tokenUsageTimeFilterLabel,
            tokenUsageTimeFilterOptions,
            latestMainTokenUsage
        } = useTokenUsage({
            pageSize: LIST_PAGE_SIZE,
            confirm: (...args) => confirmAction(...args),
            generateUUID,
            getApiKey: () => settings.apiKey,
            getApiUrl: () => settings.apiUrl,
            normalizeApiUsage,
            saveUsageRecord: window.RPHubStorage.saveUsageRecord,
            toast: (...args) => showToast(...args)
        });
        const requestTrackedChatCompletion = (options, type) => {
            const { apiUrl = settings.apiUrl, apiKey = settings.apiKey, providerId, ...params } = options;
            if (!apiUrl || !params.model || (providerId && !isCustomApiProviderId(providerId) && !apiKey?.trim())) {
                throw new Error('请先在设置中配置所选服务商的 API 地址、Key 和模型');
            }
            const request = { url: buildApiEndpoint(apiUrl, 'chat/completions'), apiKey, ...params };
            return requestChatCompletion({ ...request, onUsage: (usage, metrics) => recordApiUsage(usage, {
                type, model: request.model, apiUrl, apiKey: request.apiKey, ...metrics
            }) });
        };
        const backupActions = window.RPHubCloudBackup.useBackup({
            saveAll: async () => {
                if (!_initComplete || isConversationBusy.value || switchingConversation.value || isClassicBatchExtracting.value) {
                    throw new Error('请等待当前操作完成后再试');
                }
                if (currentCharacter.value) saveGlobalUiTemplateRuntimeForCharacter();
                if (!await saveData({ forBackup: true })) throw new Error('当前设置未能保存，请稍后重试');
            },
            toast: (...args) => showToast(...args),
            assetStore: imageAssetStore
        });

        const refreshImageCacheStats = async () => {
            if (!imageAssetStore?.getStats || !window.RPHubCloudBackup?.planOrphanCleanup) return;
            try {
                const stats = await imageAssetStore.getStats();
                const plan = await window.RPHubCloudBackup.planOrphanCleanup({
                    assetStore: imageAssetStore,
                    live: getLiveImageRefs()
                });
                imageCacheStats.count = stats.count;
                imageCacheStats.totalBytes = stats.totalBytes;
                imageCacheStats.orphanCount = plan.orphanCount;
            } catch (error) {
                console.warn('Failed to refresh image cache stats:', error);
            }
        };

        const cleanupOrphanImageCache = async () => {
            if (imageCacheBusy.value || !imageAssetStore) return;
            imageCacheBusy.value = true;
            try {
                await saveData({ forBackup: true });
                const live = getLiveImageRefs();
                const plan = await window.RPHubCloudBackup.planOrphanCleanup({ assetStore: imageAssetStore, live });
                if (!plan.orphanCount) {
                    await refreshImageCacheStats();
                    showToast('没有需要清理的未引用图片', 'info');
                    return;
                }
                const ok = await showVueConfirmModal(
                    '清理未引用图片',
                    `发现 ${plan.orphanCount} 张未被任何角色、会话或剧情分支引用的图片，预计释放 ${formatImageCacheBytes(plan.orphanBytes)}。确认清理吗？`
                );
                if (!ok) return;
                // Flush pending chat writes, then re-evaluate references right before deletion inside the shared media lock.
                if (chatHistorySaveQueue) await chatHistorySaveQueue;
                await saveData({ forBackup: true });
                const result = await window.RPHubCloudBackup.executeOrphanCleanup({
                    assetStore: imageAssetStore,
                    live: getLiveImageRefs(),
                    expectedIds: plan.orphanIds
                });
                imageCacheStats.count = result.stats.count;
                imageCacheStats.totalBytes = result.stats.totalBytes;
                // Re-scan remaining orphans instead of assuming none were skipped or newly referenced.
                const afterPlan = await window.RPHubCloudBackup.planOrphanCleanup({
                    assetStore: imageAssetStore,
                    live: getLiveImageRefs()
                });
                imageCacheStats.orphanCount = afterPlan.orphanCount;
                showToast(`已清理 ${result.deleted} 张未引用图片，释放 ${formatImageCacheBytes(result.freedBytes)}`, 'success');
            } catch (error) {
                console.error('Failed to clean orphan image cache:', error);
                showToast(error?.message || '清理图片缓存失败', 'error');
            } finally {
                imageCacheBusy.value = false;
            }
        };
        watch(currentView, (view) => { if (view === 'settings') refreshImageCacheStats(); });
        // Export Modal State
        const showExportModal = ref(false);
        const exportType = ref(null); // 'presets', 'regex', 'worldinfo', 'uitemplates'
        const exportItems = ref([]);
        const selectedExportIndices = ref(new Set());

        // Character Export Modal State
        const showCharacterExportModal = ref(false);
        const characterToExportIndex = ref(null);

        const openCharacterExportModal = (index) => {
            characterToExportIndex.value = index;
            showCharacterExportModal.value = true;
        };

        const confirmCharacterExport = (type) => {
            showCharacterExportModal.value = false;
            if (characterToExportIndex.value !== null) {
                if (type === 'json') {
                    exportCharacterJson(characterToExportIndex.value);
                } else if (type === 'chat') {
                    exportCharacterChat(characterToExportIndex.value);
                } else {
                    exportCharacterPng(characterToExportIndex.value);
                }
                characterToExportIndex.value = null;
            }
        };

        // Generator State
        const isGeneratorLoading = ref(true);
        const generatorUrl = ref('./character/index.html');

        const onGeneratorLoad = () => {
            isGeneratorLoading.value = false;
            syncSettingsToGenerator();
        };

        // Square State
        const isSquareLoading = ref(true);
        const squareBaseUrl = 'https://rphforum.sta1n.cn/';
        const squareUrl = ref(squareBaseUrl);

        const onSquareLoad = () => {
            isSquareLoading.value = false;
            getSquareFrame()?.contentWindow.postMessage({ type: 'RPHUB_IMPORT_READY' }, new URL(squareUrl.value).origin);
        };

        // Novel State
        const isNovelLoading = ref(true);
        const novelUrl = ref('./novel/index.html');

        const onNovelLoad = () => {
            isNovelLoading.value = false;
        };

        // 排序只改变位置，不改变条目的渲染身份，也不向导出数据添加内部字段。
        const sortableItemKeys = new WeakMap();
        let sortableItemSequence = 0;
        const getSortableItemKey = (item) => {
            if (!sortableItemKeys.has(item)) sortableItemKeys.set(item, ++sortableItemSequence);
            return sortableItemKeys.get(item);
        };
        let activeSortable = null;
        const initializeSortableList = (elementId, items) => {
            nextTick(() => {
                const element = document.getElementById(elementId);
                if (!element || typeof Sortable === 'undefined') return;
                activeSortable?.destroy();
                activeSortable = new Sortable(element, {
                    handle: '.sortable-list-handle',
                    draggable: '.sortable-list-item',
                    direction: 'vertical',
                    animation: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260,
                    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
                    forceFallback: true,
                    fallbackOnBody: true,
                    fallbackTolerance: 4,
                    ghostClass: 'sortable-list-placeholder',
                    chosenClass: 'sortable-list-chosen',
                    fallbackClass: 'sortable-list-preview',
                    onEnd: ({ item: movedElement, oldIndex, newIndex }) => {
                        if (!Number.isInteger(oldIndex) || !Number.isInteger(newIndex) || oldIndex === newIndex) return;
                        // 先还原 Sortable 移动过的 DOM，再让 Vue 按稳定 key 更新顺序。
                        element.insertBefore(
                            movedElement,
                            element.children[oldIndex < newIndex ? oldIndex : oldIndex + 1]
                        );
                        const item = items.value.splice(oldIndex, 1)[0];
                        items.value.splice(newIndex, 0, item);
                        saveData();
                    }
                });
            });
        };

        // Watch view change to refresh embedded pages and sortable lists
        watch(currentView, (newView) => {
            activeSortable?.destroy();
            activeSortable = null;
            settingsHelpTopic.value = '';
            if (newView === 'characters') {
                characterGridView.value = false;
                isBatchDeleteMode.value = false;
                selectedCharacterIndices.value.clear();
                hasOpenedCharacterManager.value = true;
            } else if (newView === 'generator') {
                isGeneratorLoading.value = true;
                generatorUrl.value = `./character/index.html?t=${Date.now()}`;
            } else if (newView === 'square') {
                isSquareLoading.value = true;
                squareUrl.value = `${squareBaseUrl}?t=${Date.now()}`;
            } else if (newView === 'novel') {
                isNovelLoading.value = true;
                novelUrl.value = `./novel/index.html?t=${Date.now()}`;
            } else {
                const sortable = {
                    presets: ['presets-list', presets],
                    regex: ['regex-list', regexScripts],
                    worldinfo: ['worldinfo-list', worldInfo]
                }[newView];
                if (sortable) initializeSortableList(...sortable);
            }
        });


        // --- Character-scoped persistence ---
        const getCurrentStorySessionScopeId = (characterId = currentCharacter.value?.uuid, sessionId = activeStorySessionId.value) => (
            getStorySessionScopeId(characterId, sessionId)
        );
        const getStoryBranchScopeId = (characterId, branchId = activeStoryBranchId.value) => (
            buildStoryBranchScopeId(getStorySessionScopeId(characterId, activeStorySessionId.value), branchId)
        );
        const getStoryBranchScopeIdForSession = (characterId, sessionId, branchId = STORY_BRANCH_MAIN_ID) => (
            buildStoryBranchScopeId(getStorySessionScopeId(characterId, sessionId), branchId)
        );
        const getCurrentStoryBranchScopeId = () => getStoryBranchScopeId(currentCharacter.value?.uuid);

        let chatHistorySaveTimer = null;
        let chatHistorySaveQueue = Promise.resolve(true);
        let importingChatScope = null;
        const pendingBookSaves = new Map();
        const cancelBookSavesFrom = index => {
            const scopeId = getCurrentStoryBranchScopeId();
            for (const write of pendingBookSaves.values()) {
                if (write.scopeId !== scopeId || write.index < index) continue;
                write.invalidated = true;
                write.controller.abort();
            }
        };
        let lastChatSaveErrorToastAt = 0;

        const isRetryableChatStorageError = (error) => {
            const name = String(error?.name || '');
            return isDatabaseClosingError(error)
                || ['AbortError', 'UnknownError', 'InvalidStateError', 'TransactionInactiveError'].includes(name);
        };

        const notifyChatSaveFailure = (error) => {
            console.error('Failed to save chat history after retries:', error);
            const now = Date.now();
            if (now - lastChatSaveErrorToastAt < 5000) return;
            lastChatSaveErrorToastAt = now;
            const message = error?.name === 'QuotaExceededError'
                ? '存储空间不足，聊天记录未能保存，请先释放浏览器存储空间'
                : '聊天记录保存失败，旧记录未被覆盖，请不要刷新并稍后重试';
            showToast(message, 'error', 5000);
        };

        const saveChatHistoryNow = (storyScopeId = getCurrentStoryBranchScopeId(), history = chatHistory.value, bookWrite = null) => {
            if (chatHistorySaveTimer) {
                clearTimeout(chatHistorySaveTimer);
                chatHistorySaveTimer = null;
            }
            if (!storyScopeId || storyScopeId === importingChatScope) return Promise.resolve(false);

            try {
                const historyToSave = bookWrite || pendingBookSaves.size ? cloneForStorage(history) : null;
                // Autosaves queued during a book write must follow its commit or rollback.
                const pending = [];
                for (const [floor, write] of pendingBookSaves) {
                    if (storyScopeId === write.scopeId && history[write.index] === floor && floor.content === write.content) {
                        pending.push(write);
                    }
                }
                if (bookWrite) historyToSave.at(-1).tavernBook = bookWrite.value;
                const writeHistory = historyToSave ? null : prepareListSave('chat', storyScopeId, history);
                const saveTask = async () => {
                    for (const write of pending) {
                        if (write.committed && !write.invalidated) historyToSave[write.index].tavernBook = write.value;
                    }
                    const signal = bookWrite?.controller.signal;
                    let lastError = null;
                    for (let attempt = 1; attempt <= 3; attempt++) {
                        try {
                            if (signal?.aborted) return false;
                            if (!getMainDb()) await initDB();
                            const saved = writeHistory ? await writeHistory() : await setScopedStoredValue('chat', storyScopeId, historyToSave, { clone: false, signal });
                            if (saved === false || bookWrite?.invalidated) return false;
                            if (bookWrite) bookWrite.committed = true;
                            return true;
                        } catch (error) {
                            if (signal?.aborted) return false;
                            lastError = error;
                            if (attempt === 3 || !isRetryableChatStorageError(error)) break;
                            await new Promise(resolve => setTimeout(resolve, attempt * 250));
                        }
                    }
                    notifyChatSaveFailure(lastError);
                    return false;
                };

                chatHistorySaveQueue = chatHistorySaveQueue.then(saveTask, saveTask);
                return chatHistorySaveQueue;
            } catch (error) {
                notifyChatSaveFailure(error);
                return Promise.resolve(false);
            }
        };

        const saveTavernBook = async value => {
            const history = chatHistory.value, index = history.length - 1;
            const floor = history[index];
            if (!floor || pendingBookSaves.has(floor)) return false;
            const scopeId = getCurrentStoryBranchScopeId();
            const write = { value, content: floor.content, scopeId, index, committed: false,
                invalidated: false, controller: new AbortController() };
            // Only the host can cancel the actual transaction and distinguish abort from commit.
            const timer = setTimeout(() => write.controller.abort(), 10000);
            const task = saveChatHistoryNow(scopeId, history, write);
            pendingBookSaves.set(floor, write);
            try {
                if (!await task || write.invalidated || floor.content !== write.content
                    || scopeId !== getCurrentStoryBranchScopeId() || chatHistory.value[index] !== floor) return false;
                floor.tavernBook = value;
                return true;
            } finally {
                clearTimeout(timer);
                pendingBookSaves.delete(floor);
            }
        };

        const scheduleChatHistorySave = () => {
            if (chatHistorySaveTimer) clearTimeout(chatHistorySaveTimer);
            const delay = isGenerating.value ? 1500 : 300;
            chatHistorySaveTimer = setTimeout(() => {
                chatHistorySaveTimer = null;
                saveChatHistoryNow();
            }, delay);
        };

        const flushPendingChatHistorySave = () => chatHistorySaveTimer ? saveChatHistoryNow() : chatHistorySaveQueue;
        const saveOnHide = () => {
            if (document.hidden) flushPendingChatHistorySave();
        };

        const saveMemorySettingsNow = async () => {
            if (!_initComplete) return;
            await setStoredValue('memory_settings', memorySettings);
        };

        const saveClassicMemoriesNow = async (
            storyScopeId = getCurrentStoryBranchScopeId(),
            memorySource = classicMemories.value
        ) => {
            if (!storyScopeId || (!_classicMemoriesLoaded && memorySource === classicMemories.value)) return;
            await prepareListSave('classic_memories', storyScopeId, memorySource)();
        };

        const saveCharactersNow = () => setStoredValue('characters', characters.value);
        let imageKeysSaveTimer = null;
        const saveImageProviderKeysNow = async () => {
            const plainKeys = JSON.parse(JSON.stringify(imageProviderKeys));
            await setStoredValue('image_provider_keys', plainKeys);
        };
        const scheduleImageProviderKeysSave = () => {
            clearTimeout(imageKeysSaveTimer);
            imageKeysSaveTimer = setTimeout(() => {
                imageKeysSaveTimer = null;
                saveImageProviderKeysNow().catch(error => console.error('Save image provider keys failed:', error));
            }, 400);
        };

        // Sanitize persisted chat messages' generatedImages (strip token/api_key, drop transient fields).
        const redactImageExportText = value => {
            const raw = RPHubImageGeneration.sanitizeError(String(value || ''), Object.values(imageProviderKeys || {}));
            return RPHubImageProviders.redactSecret(raw, Object.values(imageProviderKeys || {})).slice(0, 200);
        };
        const sanitizeMessageGeneratedImages = (messages) => (messages || []).map(msg => {
            if (!msg || !Array.isArray(msg.generatedImages)) return msg;
            let changed = false;
            const cleaned = msg.generatedImages.map(item => {
                if (!item || typeof item !== 'object') return item;
                const sanitized = imageGenerationService.sanitizeImageRecord(item);
                delete sanitized.blob;
                delete sanitized.displayUrl;
                const persisted = {
                    tag: item.tag ?? '',
                    size: item.size || sanitized.size || '',
                    id: item.id || item.remoteJobId || item.jobId || '',
                    status: sanitized.status || item.status || 'done',
                    imageUrl: sanitized.imageUrl || ''
                };
                if (sanitized.providerId || item.providerId) persisted.providerId = sanitized.providerId || item.providerId;
                // Never fall back to item.model when sanitizeImageRecord blanked it (likely secret).
                if (sanitized.model) persisted.model = sanitized.model;
                // assetId is only meaningful in this device's IndexedDB; mark that media is not embedded in JSONL.
                if (sanitized.assetId || item.assetId) {
                    persisted.assetId = sanitized.assetId || item.assetId;
                    persisted.assetLocalOnly = true;
                }
                if (!persisted.imageUrl && item.imageUrl) {
                    const safeUrl = redactImageExportText(item.imageUrl).split('&token=')[0].replace(/\?token=[^&]*/i, '');
                    persisted.imageUrl = /([?&](?:token|key|api_?key)=)|\/generate\?/i.test(safeUrl) ? '' : safeUrl;
                }
                if (persisted.status === 'failed' && item.error !== undefined) {
                    persisted.error = redactImageExportText(item.error);
                }
                if (JSON.stringify(persisted) !== JSON.stringify(item)) changed = true;
                return persisted;
            });
            return changed ? { ...msg, generatedImages: cleaned } : msg;
        });

        const saveData = async (options = {}) => {
            const { saveMemories = true, saveCharacters = true, saveChat = true } = options;
            // Settings saves can span a restore or a switch. Never persist a partially loaded conversation.
            const scopeId = saveChat && _initComplete && !switchingConversation.value ? getCurrentStoryBranchScopeId() : null;
            const stillSelected = () => scopeId && !switchingConversation.value && scopeId === getCurrentStoryBranchScopeId();
            try {
                settings.contextSize = MAX_CONTEXT_SIZE;
                normalizeActiveToolAggressivenessSettings();
                const values = {
                    settings, presets: presets.value, regex: regexScripts.value,
                    image_provider_keys: JSON.parse(JSON.stringify(imageProviderKeys)),
                    global_regex: globalRegexScripts.value, worldinfo: worldInfo.value,
                    global_worldinfo: globalWorldInfo.value,
                    global_ui_templates: globalUiTemplates.value, active_tools: normalizeActiveTools()
                };
                if (saveCharacters) values.characters = characters.value;
                // The snapshot also needs default worldbook settings before the first slider change.
                if (options.forBackup) values.worldinfo_settings = worldInfoSettings;
                if (_initComplete) {
                    values.user = user;
                    values.user_profiles = userProfiles.value;
                    values.memory_settings = memorySettings;
                    if (activeProfileId.value) values.active_profile_id = activeProfileId.value;
                }
                if (stillSelected()) values.last_active_char = currentCharacterIndex.value;
                if (!await setStoredValues(values)) return false;

                // Save Chat State
                if (stillSelected()) {
                    const saved = stillSelected() && await saveChatHistoryNow();
                    if (options.forBackup && !saved) throw new Error('当前聊天未能保存，请稍后重试');
                } else if (options.forBackup && currentCharacter.value) {
                    throw new Error('当前会话已切换，请重新备份');
                }

                // Save Memory State
                if (saveMemories && stillSelected()) {
                    await saveClassicMemoriesNow();
                }
                return true;
            } catch (e) {
                if (options.forBackup) throw e;
                console.error('Save failed:', e);
                if (e.name === 'QuotaExceededError') {
                    showToast('存储空间不足，无法保存', 'error');
                }
                return false;
            }
        };

        const saveConversationMutationNow = async ({ saveTemplateRuntime = false } = {}) => {
            try {
                const storyScopeId = getCurrentStoryBranchScopeId();
                const historySource = chatHistory.value;
                const classicMemorySource = classicMemories.value;
                if (saveTemplateRuntime) {
                    saveGlobalUiTemplateRuntimeForCharacter(currentCharacter.value, activeStoryBranchId.value);
                }
                if (!await saveChatHistoryNow(storyScopeId, historySource)) return false;
                await saveClassicMemoriesNow(storyScopeId, classicMemorySource);
                if (saveTemplateRuntime) {
                    await setStoredValues({ characters: characters.value, global_ui_templates: globalUiTemplates.value });
                }
                return true;
            } catch (e) {
                console.error('Save conversation mutation failed:', e);
                showToast('会话改动未能完整保存，请重试', 'error');
                return false;
            }
        };

        // Auto-save memory settings when changed (debounced to avoid lag on slider drag)
        let _memorySettingsSaveTimer = null;
        watch(memorySettings, () => {
            clearTimeout(_memorySettingsSaveTimer);
            _memorySettingsSaveTimer = setTimeout(() => {
                saveMemorySettingsNow().catch(e => console.error('Save memory settings failed:', e));
            }, 500);
        }, { deep: true });

        const loadData = async () => {
            try {
                await initDB();

                // Load from DB
                const savedChars = await getStoredValue('characters');
                if (savedChars) {
                    // Migration: Ensure all characters have a UUID and createdAt
                    let migrated = false;
                    const migrations = [];
                    savedChars.forEach((char, index) => {
                        if (!char) return;
                        if (!char.uuid) {
                            char.uuid = generateUUID();
                            migrated = true;
                            migrations.push({ index, uuid: char.uuid });
                        }
                        if (!char.createdAt) {
                            // Use a slightly offset timestamp based on index to preserve some order for old cards
                            char.createdAt = Date.now() - (savedChars.length - index) * 1000;
                            migrated = true;
                        }
                        if (Object.prototype.hasOwnProperty.call(char, 'scenario')) {
                            delete char.scenario;
                            migrated = true;
                        }
                    });
                    characters.value = savedChars.filter(Boolean);
                    if (migrated) {
                        for (const { index, uuid } of migrations) {
                            const oldChat = await getScopedStoredValue('chat', index);
                            if (oldChat !== undefined) await setScopedStoredValue('chat', uuid, oldChat, { clone: false });
                        }
                        await saveCharactersNow();
                        for (const { index } of migrations) await deleteScopedStoredValue('chat', index);
                    }
                }

                const savedSettings = await getStoredValue('settings');
                if (savedSettings) {
                    Object.keys(savedSettings).forEach(key => {
                        if (Object.prototype.hasOwnProperty.call(settings, key)) {
                            settings[key] = savedSettings[key];
                        }
                    });
                    // Prefer synchronous localStorage choices if a previous IndexedDB write was interrupted.
                    const persistedNotifyChannel = readStoredNotifyChannel();
                    if (persistedNotifyChannel) settings.updateNotifyChannel = persistedNotifyChannel;
                    try {
                        const persistedChannel = localStorage.getItem(UPDATE_CHANNEL_SELECTED_KEY);
                        if (persistedChannel === 'stable' || persistedChannel === 'dev' || persistedChannel === 'off') {
                            settings.updateChannel = persistedChannel;
                        }
                    } catch { /* Ignore storage errors. */ }
                    // Lossless migration of legacy imageGenKey/imageModel/imageStyle/customImageArtists/imageSize
                    // into the sta1n-nai slot + isolated rp_hub_image_provider_keys BEFORE legacy whitelist checks.
                    try {
                        const storedKeys = await getStoredValue('image_provider_keys') || {};
                        const migrated = RPHubImageProviders.migrateLegacyImageSettings(savedSettings, storedKeys);
                        settings.imageProviderVersion = migrated.settingsPatch.imageProviderVersion;
                        settings.imageProviderId = migrated.settingsPatch.imageProviderId;
                        settings.imageProviders = migrated.settingsPatch.imageProviders;
                        settings.imageGenCount = migrated.settingsPatch.imageGenCount;
                        for (const [pid, keyValue] of Object.entries(migrated.keys)) {
                            if (keyValue || !(pid in imageProviderKeys)) imageProviderKeys[pid] = String(keyValue || '');
                        }
                        for (const pid of new Set([...Object.keys(imageProviderKeys), ...Object.keys(settings.imageProviders || {})])) {
                            if (isImageKeyOriginBoundProvider(pid)) {
                                rememberCustomKeyBindingOrigin(pid, settings.imageProviders[pid]);
                            }
                        }
                            // Sync legacy mirror fields from the sta1n-nai slot for old templates/references.
                        const sta1nSlot = settings.imageProviders['sta1n-nai'];
                        settings.imageModel = sta1nSlot.model || settings.imageModel;
                        settings.imageStyle = (settings.imageModel === 'nai-diffusion-5-full'
                            && v5UnsupportedImageStyles.has(sta1nSlot.style)) ? 'vertical' : (sta1nSlot.style || settings.imageStyle);
                        if (settings.imageModel === 'nai-diffusion-5-full' && v5UnsupportedImageStyles.has(sta1nSlot.style)) {
                            sta1nSlot.style = 'vertical';
                        }
                        settings.customImageArtists = sta1nSlot.customImageArtists || '';
                        settings.imageSize = sta1nSlot.size || settings.imageSize;
                        if (migrated.removeLegacyKey || migrated.migrated) {
                            // Atomically persist keys and cleaned settings in one transaction; on failure keep old data intact.
                            const cleanedSettings = { ...savedSettings, ...migrated.settingsPatch };
                            delete cleanedSettings.imageGenKey;
                            const committed = await setStoredValues({
                                image_provider_keys: JSON.parse(JSON.stringify(imageProviderKeys)),
                                settings: cleanedSettings
                            });
                            if (committed === false) throw new Error('迁移写入未完成');
                        }
                    } catch (migrationError) {
                        console.error('Image settings migration failed; keeping original settings:', migrationError);
                    }
                    if (!Object.prototype.hasOwnProperty.call(savedSettings, 'apiProviderId')) {
                        const legacyProvider = getApiProviderByUrl(savedSettings.apiUrl);
                        settings.apiProviderId = legacyProvider?.id || (savedSettings.apiUrl ? 'custom' : DEFAULT_API_PROVIDER_ID);
                        if (!legacyProvider && savedSettings.apiUrl) settings.customApiUrl = savedSettings.apiUrl;
                    }
                    normalizeApiProviderSettings(savedSettings);
                } else {
                    normalizeApiProviderSettings();
                }
                settings.fontSize = normalizeFontSize(settings.fontSize);
                normalizeModelSettings();
                if (!imageModelOptions.some(option => option.value === settings.imageModel)) {
                    settings.imageModel = imageModelOptions[0].value;
                }
                if (settings.imageModel === 'nai-diffusion-5-full' && v5UnsupportedImageStyles.has(settings.imageStyle)) {
                    settings.imageStyle = 'vertical';
                    if (settings.imageProviders['sta1n-nai']) settings.imageProviders['sta1n-nai'].style = 'vertical';
                }
                if (!imageSizeOptions.some(option => option.value === settings.imageSize)) {
                    const legacySize = String(settings.imageSize || '');
                    settings.imageSize = legacySize.includes('横') ? '横图' : legacySize.includes('方') ? '方图' : '竖图';
                }
                settings.imageGenCount = Math.min(8, Math.max(2, Math.round(Number(settings.imageGenCount) || 2)));
                // Fonts are chosen per context now; drop the retired global font setting.
                delete settings.fontFamily;
                delete settings.fontFamilyVersion;
                delete settings.renderLayerLimit;
                settings.contextSize = MAX_CONTEXT_SIZE;
                settings.stream = savedSettings?.stream !== false;
                normalizeActiveToolAggressivenessSettings();

                const savedPresets = await getStoredValue('presets');
                if (savedPresets) presets.value = savedPresets.map(normalizePreset);

                const savedGlobalRegex = await getStoredValue('global_regex');
                if (savedGlobalRegex) globalRegexScripts.value = savedGlobalRegex.map(script => normalizeRegexScript(script, 'global'));

                const savedRegex = await getStoredValue('regex');
                if (savedGlobalRegex) {
                    regexScripts.value = JSON.parse(JSON.stringify(globalRegexScripts.value)).map(script => normalizeRegexScript(script, 'global'));
                } else if (savedRegex) {
                    regexScripts.value = savedRegex.map(script => normalizeRegexScript(script, 'character'));
                }

                const savedGlobalWI = await getStoredValue('global_worldinfo');
                if (savedGlobalWI) globalWorldInfo.value = savedGlobalWI.map(entry => normalizeWorldInfoEntry({ ...entry, scope: 'global' }));

                const savedWI = await getStoredValue('worldinfo');
                if (savedGlobalWI) {
                    worldInfo.value = JSON.parse(JSON.stringify(globalWorldInfo.value)).map(entry => normalizeWorldInfoEntry({ ...entry, scope: 'global' }));
                } else if (savedWI) {
                    worldInfo.value = savedWI.map(normalizeWorldInfoEntry);
                }

                const savedGlobalUiTemplates = await getStoredValue('global_ui_templates');
                if (savedGlobalUiTemplates) globalUiTemplates.value = savedGlobalUiTemplates.map(template => normalizeUiTemplate({ ...template, scope: 'global' }));

                const savedActiveTools = await getStoredValue('active_tools');
                normalizeActiveTools(savedActiveTools || activeTools.value);

                const savedWISettings = await getStoredValue('worldinfo_settings');
                if (savedWISettings) {
                    ['scanDepth', 'maxDepth'].forEach(key => {
                        if (savedWISettings[key] !== undefined) worldInfoSettings[key] = savedWISettings[key];
                    });
                }

                const savedUser = await getStoredValue('user');
                if (savedUser) Object.assign(user, savedUser);
                if (!user.uuid) user.uuid = generateUUID(); // Ensure UUID

                const savedProfiles = await getStoredValue('user_profiles');
                const savedActiveId = await getStoredValue('active_profile_id');

                if (savedProfiles && savedProfiles.length > 0) {
                    userProfiles.value = savedProfiles.map(profile => ({ ...profile, preferences: String(profile?.preferences || '') }));
                    activeProfileId.value = savedActiveId || savedProfiles[0].uuid;
                    const activeProfile = userProfiles.value.find(p => p.uuid === activeProfileId.value);
                    if (activeProfile) {
                        Object.assign(user, activeProfile);
                        if (!user.uuid) user.uuid = activeProfileId.value;
                    }
                } else {
                    // Migrate single user to profiles
                    const firstProfile = JSON.parse(JSON.stringify(user));
                    if (!firstProfile.uuid) firstProfile.uuid = generateUUID();
                    user.uuid = firstProfile.uuid;
                    userProfiles.value = [firstProfile];
                    activeProfileId.value = firstProfile.uuid;
                }

                // Load Last Active Character Index
                const lastCharIndex = await getStoredValue('last_active_char');
                if (lastCharIndex !== undefined) {
                    lastActiveCharacterId.value = lastCharIndex;
                }

                // Load Memory Settings
                const savedMemorySettings = await getStoredValue('memory_settings');
                if (savedMemorySettings) Object.assign(memorySettings, savedMemorySettings);
                normalizeMemorySettings();

                const savedTokenUsageHistory = await getStoredValue('token_usage_history');
                if (Array.isArray(savedTokenUsageHistory)) {
                    tokenUsageHistory.value = savedTokenUsageHistory
                        .filter(record => record && typeof record === 'object')
                        .map(record => ({
                            ...record,
                            cacheWriteTokens: Number.isFinite(record.cacheWriteTokens) ? record.cacheWriteTokens : 0
                        }))
                        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
                }

            } catch (e) {
                console.error('Failed to load saved data', e);
                window.RPHubStorage.pauseWrites();
                window.RPHubUtils.showLoadError('本地存档');
                return false;
            }
            return true;
        };

        // Sync World Info and Regex to Current Character
        watch(worldInfo, (newVal) => {
            // 切换或加载角色时世界书本就是“全局 + 该角色”拼出来的，无需反向同步，省下整份世界书的几轮序列化。
            if (_isApplyingCharacterScopedData) return;
            const normalized = JSON.parse(JSON.stringify(newVal)).map(normalizeWorldInfoEntry);
            const globalEntries = normalized.filter(entry => entry.scope === 'global');
            if (JSON.stringify(globalWorldInfo.value) !== JSON.stringify(globalEntries)) {
                globalWorldInfo.value = globalEntries;
            }
            if (currentCharacterIndex.value !== -1 && characters.value[currentCharacterIndex.value]) {
                // Only update if different to avoid infinite loops or unnecessary updates
                const char = characters.value[currentCharacterIndex.value];
                const characterEntries = normalized.filter(entry => entry.scope !== 'global');
                if (JSON.stringify(char.worldInfo) !== JSON.stringify(characterEntries)) {
                    char.worldInfo = characterEntries;
                }
            }
        }, { deep: true });

        watch(regexScripts, (newVal) => {
            const normalized = JSON.parse(JSON.stringify(newVal)).map(script => normalizeRegexScript(script));
            const globalScripts = normalized.filter(script => script.scope === 'global');
            if (JSON.stringify(globalRegexScripts.value) !== JSON.stringify(globalScripts)) {
                globalRegexScripts.value = globalScripts;
            }
            if (currentCharacterIndex.value !== -1 && characters.value[currentCharacterIndex.value]) {
                if (_isApplyingCharacterScopedData) return;
                const char = characters.value[currentCharacterIndex.value];
                const characterScripts = normalized.filter(script => script.scope !== 'global');
                if (JSON.stringify(char.regexScripts) !== JSON.stringify(characterScripts)) {
                    char.regexScripts = characterScripts;
                }
            }
        }, { deep: true });

        watch(recentGenerationTimes, (newVal) => {
            if (currentCharacterIndex.value !== -1 && characters.value[currentCharacterIndex.value]) {
                const char = characters.value[currentCharacterIndex.value];
                if (JSON.stringify(char.recentGenerationTimes) !== JSON.stringify(newVal)) {
                    char.recentGenerationTimes = JSON.parse(JSON.stringify(newVal));
                }
            }
        }, { deep: true });

        // Auto Image Gen & Stream Linkage
        const isAutoImageGenEnabled = computed({
            get: () => {
                const entry = worldInfo.value.find(w => w.comment === '自动生图');
                return entry ? entry.enabled : false;
            },
            set: (val) => {
                const entry = worldInfo.value.find(w => w.comment === '自动生图');
                if (entry) {
                    entry.enabled = val;
                } else {
                    showToast('未找到“自动生图”世界书条目，请确认配置', 'warning');
                }
            }
        });

        const showAutoImageGenToggleToast = (enabled) => {
            showToast(enabled ? '自动生图已开启' : '自动生图已关闭', enabled ? 'success' : 'info');
        };

        const setAutoImageGenEnabled = (enabled) => {
            isAutoImageGenEnabled.value = enabled;
            const changed = isAutoImageGenEnabled.value === enabled;
            if (changed) showAutoImageGenToggleToast(enabled);
            return changed;
        };

        const toggleAutoImageGen = () => {
            setAutoImageGenEnabled(!isAutoImageGenEnabled.value);
        };

        const setWorldInfoEnabled = (entry, enabled, event) => {
            if (entry?.comment === '自动生图') {
                const changed = setAutoImageGenEnabled(enabled);
                if (!changed && event?.target) event.target.checked = isAutoImageGenEnabled.value;
                return;
            }

            if (entry) entry.enabled = enabled;
        };

        const imageCardTemplate = `<div class="generated-image-card is-generating" data-image-tag="$1" style="width:100%;height:auto;max-width:100%;box-sizing:border-box;padding:2px;border:1px solid rgba(255,255,255,.58);background:transparent;position:relative;border-radius:12px;overflow:hidden;display:flex;justify-content:center;align-items:center;box-shadow:0 4px 14px rgba(148,163,184,.06)"><img alt="" style="max-width:100%;height:100%;width:100%;display:block;object-fit:contain;border-radius:9px;transition:transform .3s ease"><div class="generated-image-progress" aria-live="polite"><svg class="generated-image-spinner" viewBox="0 0 50 50" aria-hidden="true"><circle class="generated-image-spinner-path" cx="25" cy="25" r="20" fill="none" stroke-width="2"></circle></svg><span class="generated-image-progress-label">等待生成</span><span class="generated-image-progress-track"><i class="generated-image-progress-bar"></i></span></div><button type="button" class="generated-image-reroll" title="重新生成图片" aria-label="重新生成图片"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg></button></div>`;
        const generatedImageTasks = new Map();
        let generatedImageObserver = null;

        const getImageProviderIdForRecord = record => record?.providerId || 'sta1n-nai';

        const buildTransientSta1nDisplayUrl = (jobId, providerId = 'sta1n-nai') => {
            const token = String(imageProviderKeys['sta1n-nai'] || '').trim();
            if (!token || !jobId) return '';
            const base = String(settings.imageProviders['sta1n-nai']?.baseUrl || IMAGE_GEN_BASE_URL).replace(/\/+$/, '');
            return `${base}/api/jobs/${encodeURIComponent(jobId)}/content?token=${encodeURIComponent(token)}`;
        };

        const cardObjectUrlRefs = new WeakMap();
        const releaseCardObjectUrl = (card) => {
            const ref = cardObjectUrlRefs.get(card);
            if (!ref && !card?.dataset?.imageAssetId) return;
            cardObjectUrlRefs.delete(card);
            const assetId = ref?.assetId || card.dataset.imageAssetId;
            if (assetId) imageObjectUrlRegistry.release(assetId);
            else if (ref?.url) { try { URL.revokeObjectURL(ref.url); } catch (_) { } }
            if (card.dataset) delete card.dataset.imageAssetId;
        };
        const releaseRemovedCardObjectUrls = (root) => {
            if (!root || root.nodeType !== Node.ELEMENT_NODE) return;
            if (root.classList?.contains('generated-image-card')) releaseCardObjectUrl(root);
            root.querySelectorAll?.('.generated-image-card').forEach(releaseCardObjectUrl);
        };

        const cardImageRenderSeq = new WeakMap();
        const normalizeImageDimensions = (width, height) => {
            if ((typeof width !== 'number' && typeof width !== 'string') || (typeof height !== 'number' && typeof height !== 'string')) return null;
            const rawW = typeof width === 'string' ? width.trim() : width;
            const rawH = typeof height === 'string' ? height.trim() : height;
            if (rawW === '' || rawH === '') return null;
            const w = Math.round(Number(rawW));
            const h = Math.round(Number(rawH));
            if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return null;
            const ratio = w / h;
            if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 10) return null;
            return { width: w, height: h };
        };
        const applyGeneratedImageAspectRatio = (targetCard, width, height) => {
            const dims = normalizeImageDimensions(width, height);
            if (targetCard && dims) targetCard.style.aspectRatio = `${dims.width} / ${dims.height}`;
        };

        const renderGeneratedImageState = (card, state) => {
            const renderSeq = (cardImageRenderSeq.get(card) || 0) + 1;
            cardImageRenderSeq.set(card, renderSeq);
            const isCurrentRender = () => cardImageRenderSeq.get(card) === renderSeq;
            const image = card.querySelector('img');
            if (image) {
                image.onload = null;
                image.onerror = null;
            }
            const nextObjectUrl = typeof state.src === 'string' && state.src.startsWith('blob:') ? state.src : '';
            const prevRef = cardObjectUrlRefs.get(card);
            if (prevRef && prevRef.url !== nextObjectUrl) releaseCardObjectUrl(card);
            card.dataset.imageJobId = state.id || state.jobId || '';
            const progress = Math.max(0, Math.min(100, Number(state.progress ?? state.generationProgress?.percent ?? 0)));
            const label = card.querySelector('.generated-image-progress-label');
            const bar = card.querySelector('.generated-image-progress-bar');
            const isQueued = state.status === 'queued' || state.status === 'loading'
                || state.status === 'optimizing' || state.status === 'retrying' || !state.status;
            card.classList.toggle('is-waiting', isQueued);
            if (bar) bar.style.width = `${progress}%`;

            if (isQueued) {
                if (label) label.textContent = state.status === 'optimizing'
                    ? '优化提示词…'
                    : state.status === 'retrying'
                        ? (state.attempt && state.maxAttempts
                            ? `被审核拦截，降级重写 (${state.attempt}/${state.maxAttempts})…`
                            : '被审核拦截，降级重写…')
                        : state.queuePosition
                            ? `排队中 · 第 ${state.queuePosition} / ${state.queuedCount || state.queuePosition} 个`
                            : '等待生成';
                return;
            }
            if (state.status === 'running') {
                if (label) label.textContent = state.colabStage || (progress ? `生成中 ${Math.round(progress)}%` : '生成中');
                return;
            }
            if (state.status === 'failed' || state.status === 'error' || state.status === 'missing') {
                card.classList.remove('is-generating');
                card.classList.add('is-generation-error');
                if (label) label.textContent = state.reason || state.error || '图片不可用，可手动重新生成';
                return;
            }

            const imageUrl = state.src || state.displayUrl || state.imageUrl || '';
            if (!imageUrl) {
                card.classList.remove('is-generating');
                card.classList.add('is-generation-error');
                if (label) label.textContent = state.reason || state.error || '原图暂不可读取，可手动重新生成';
                return;
            }
            if (nextObjectUrl) {
                cardObjectUrlRefs.set(card, {
                    url: nextObjectUrl,
                    assetId: state.assetId && imageObjectUrlRegistry ? state.assetId : ''
                });
                if (state.assetId) card.dataset.imageAssetId = state.assetId;
                else delete card.dataset.imageAssetId;
            } else {
                delete card.dataset.imageAssetId;
            }
            applyGeneratedImageAspectRatio(card, state.width, state.height);
            image.style.height = '100%';
            image.onload = () => {
                if (!isCurrentRender()) return;
                applyGeneratedImageAspectRatio(card, image.naturalWidth, image.naturalHeight);
            };
            image.onerror = () => {
                if (!isCurrentRender()) return;
                card.classList.add('is-generation-error');
                if (label) label.textContent = '原图加载失败，可手动重新生成';
            };
            image.src = imageUrl;
            if (isCurrentRender() && image.complete && image.naturalWidth > 0 && image.naturalHeight > 0) {
                applyGeneratedImageAspectRatio(card, image.naturalWidth, image.naturalHeight);
            }
            card.classList.remove('is-generating', 'is-generation-error', 'is-waiting');
            card.dataset.imageJobState = 'done';
        };

        // Resolve saved records: IndexedDB assetId -> safe URL -> sta1n-nai local job recovery -> missing.
        const renderSavedGeneratedImage = async (card, saved) => {
            const resolved = await imageGenerationService.resolveHistoryImage(saved, { keys: imageProviderKeys });
            if (!card.isConnected) return resolved;
            if (resolved.source === 'asset') {
                const url = imageObjectUrlRegistry.acquire(saved.assetId, resolved.blob);
                renderGeneratedImageState(card, { status: 'done', id: saved.id, assetId: saved.assetId, src: url, width: saved.width, height: saved.height });
            } else if (resolved.source === 'url') {
                renderGeneratedImageState(card, { status: 'done', id: saved.id, imageUrl: resolved.url, width: saved.width, height: saved.height });
            } else if (resolved.source === 'driver-job') {
                renderGeneratedImageState(card, {
                    status: 'done', id: resolved.jobId,
                    imageUrl: buildTransientSta1nDisplayUrl(resolved.jobId),
                    width: saved.width, height: saved.height
                });
            } else {
                renderGeneratedImageState(card, { status: 'missing', reason: resolved.reason, id: saved.id || '' });
            }
            return resolved;
        };

        // Build a snapshot isolated from later settings mutations so running tasks keep their config.
        const snapshotActiveImageForTask = (mode = colab.ui.prefs.mode) => {
            if (mode === 'colab') {
                const snapshot = colab.snapshot();
                return { providerId: 'colab', slot: snapshot, snapshot, useColab: true };
            }
            const providerId = settings.imageProviderId || 'sta1n-nai';
            const slot = { ...(settings.imageProviders[providerId] || {}) };
            slot.params = { ...(slot.params || {}) };
            return { providerId, slot, snapshot: { ...slot, key: imageProviderKeys[providerId] || '' } };
        };

        // One-off generation in the Android advanced panel never changes chat or workshop defaults.
        const manualImage = reactive({
            prompt: 'scenery, lighthouse on a green cliff, ocean waves, sunset, luminous clouds, seagulls, warm colors, anime landscape, no humans, masterpiece, best quality',
            busy: false, error: '', preview: '', source: '', png: false, saving: false
        });
        let manualImageBlob = null;
        let manualImageController = null;
        const clearManualPreview = () => {
            if (manualImageBlob && manualImage.preview) URL.revokeObjectURL(manualImage.preview);
            manualImageBlob = null;
            manualImage.preview = '';
        };
        const drawManualImage = async mode => {
            const prompt = manualImage.prompt.trim();
            if (!prompt || manualImage.busy || manualImage.saving) return;
            const { providerId, slot, snapshot, useColab } = snapshotActiveImageForTask(mode);
            const source = useColab ? 'Colab' : (slot.name || activeImageProvider.value.name || providerId);
            if (!useColab && !await showVueConfirmModal('仅本次使用在线生图',
                '将把当前提示词发送给 ' + source + '，可能产生费用。确定继续吗？')) return;
            const controller = new AbortController();
            manualImageController = controller;
            manualImage.busy = true;
            manualImage.error = '';
            try {
                const request = { prompt, purpose: 'test', fresh: true, persistAsset: false, signal: controller.signal };
                const result = useColab ? await colab.generate(snapshot, request) : await imageGenerationService.generate({
                    ...request, providerId, snapshot, model: slot.model, size: slot.size || slot.defaultSize,
                    customArtists: RPHubImageProviders.resolveImageSlotCustomArtists(providerId, slot, settings.customImageArtists),
                    negativePrompt: slot.params?.negativePrompt || slot.params?.negative_prompt
                });
                if (controller.signal.aborted) return;
                if (result.status !== 'done' || !(result.blob || result.imageUrl || result.displayUrl)) {
                    manualImage.error = result.error || '没有收到可显示的图片';
                    return;
                }
                clearManualPreview();
                manualImageBlob = result.blob || null;
                manualImage.preview = result.blob ? URL.createObjectURL(result.blob) : result.displayUrl || result.imageUrl;
                manualImage.source = source;
                manualImage.png = result.blob?.type === 'image/png';
            } catch (_) {
                if (!controller.signal.aborted) manualImage.error = '生成图片失败，请重试';
            } finally {
                manualImage.busy = false;
                manualImageController = null;
            }
        };
        const saveManualImage = async () => {
            if (!manualImageBlob || manualImage.saving) return;
            manualImage.saving = true;
            try {
                const saved = await cardUtils.downloadBlob(manualImageBlob, 'RP-Hub-' + Date.now() + '.png');
                showToast(saved?.displayPath ? '已保存到 ' + saved.displayPath : '图片已保存', 'success');
            } catch (_) {
                showToast('未能保存图片，请重试', 'warning');
            } finally {
                manualImage.saving = false;
            }
        };

        const resolveGeneratedImageDriver = (providerId, slot) => {
            const custom = String(providerId || '').startsWith('custom-');
            const preset = RPHubImageProviders.PRESETS?.[providerId] || null;
            const driverId = custom
                ? (slot?.driver || '')
                : (preset?.driver || slot?.driver || providerId || '');
            if (!driverId) return null;
            return window.RPHubImageDrivers?.[driverId] || window.RPHubImageDrivers?.[providerId] || null;
        };

        const getGeneratedImageSceneExcerpt = (messageId) => {
            if (messageId === undefined || messageId === null || messageId === '') return '';
            const message = chatHistory.value.find(item => String(item?.id ?? '') === String(messageId));
            if (!message) return '';
            const rawContent = typeof message.content === 'string' ? message.content : '';
            const main = parseCot(rawContent).main;
            return RPHubImagePromptOptimizer?.stripImageTags
                ? RPHubImagePromptOptimizer.stripImageTags(main)
                : main;
        };

        const optimizeGeneratedImagePrompt = async (tag, messageId, slot, customArtists, signal) => {
            if (!RPHubImagePromptOptimizer || typeof RPHubImagePromptOptimizer.optimizeImagePrompt !== 'function') {
                return { prompt: tag, optimized: false, reason: 'optimizer_unavailable' };
            }
            const optimizeTarget = slot?.params?.promptOptimizeModel === 'assist' ? 'assistModel' : 'model';
            const route = resolveModel(optimizeTarget);
            return RPHubImagePromptOptimizer.optimizeImagePrompt({
                tag,
                scene: getGeneratedImageSceneExcerpt(messageId),
                characterName: currentCharacter.value?.name || '',
                style: customArtists,
                negativePrompt: slot?.params?.negativePrompt || slot?.params?.negative_prompt || ''
            }, {
                signal,
                chatCompletion: async ({ messages, stream, temperature, signal: requestSignal }) => {
                    const response = await requestTrackedChatCompletion({
                        ...route, messages, stream, temperature, signal: requestSignal
                    }, 'image_prompt');
                    const content = typeof response?.content === 'string' ? response.content : '';
                    return { content: parseCot(content).main };
                }
            });
        };

        const rewriteGeneratedImagePrompt = async ({
            tag, messageId, slot, customArtists, previousPrompt, rejectionReason, level, triedPrompts, signal
        }) => {
            if (!RPHubImagePromptOptimizer || typeof RPHubImagePromptOptimizer.rewritePromptForModeration !== 'function') {
                return { prompt: '', rewritten: false, level, reason: 'optimizer_unavailable' };
            }
            const optimizeTarget = slot?.params?.promptOptimizeModel === 'assist' ? 'assistModel' : 'model';
            const route = resolveModel(optimizeTarget);
            return RPHubImagePromptOptimizer.rewritePromptForModeration({
                tag,
                previousPrompt,
                rejectionReason,
                level,
                triedPrompts,
                scene: getGeneratedImageSceneExcerpt(messageId),
                characterName: currentCharacter.value?.name || '',
                style: customArtists,
                negativePrompt: slot?.params?.negativePrompt || slot?.params?.negative_prompt || ''
            }, {
                signal,
                chatCompletion: async ({ messages, stream, temperature, signal: requestSignal }) => {
                    const response = await requestTrackedChatCompletion({
                        ...route, messages, stream, temperature, signal: requestSignal
                    }, 'image_prompt');
                    const content = typeof response?.content === 'string' ? response.content : '';
                    return { content: parseCot(content).main };
                }
            });
        };

        // 两段式图生图精修（如 ComfyUI Seedream）：用原始标签构造编辑指令，保持人物与构图不变
        const buildImageRefineInstruction = (tag, extra = '') => {
            const cleanTag = String(tag || '').trim();
            const extraText = String(extra || '').trim();
            const base = `基于这张底图进行图生图修改，按以下画面描述重新绘制：${cleanTag}。严格保持原图中人物的面孔五官、发型发色、姿势、构图与镜头角度、光线氛围和背景环境不变，按描述调整服装状态与身体暴露程度；写实摄影质感，自然的人体结构。`;
            return extraText ? `${base} ${extraText}` : base;
        };

        const shouldRefineGeneratedImage = (tag) => {
            if (!settings.imageRefineEnabled) return false;
            const refineProviderId = String(settings.imageRefineProviderId || '').trim();
            const refineSlot = settings.imageProviders[refineProviderId];
            if (!refineProviderId || !supportsImageRefineProvider(refineProviderId, refineSlot)) return false;
            if ((settings.imageRefineTrigger || 'nsfw') === 'nsfw') {
                return /\b(?:nsfw|explicit|r18|nude|naked|topless|nipples?|bare breasts?|undressing|nudity)\b/i.test(String(tag || ''));
            }
            return true;
        };

        const refineGeneratedImageRecord = async (record, { tag, publish, controller }) => {
            // URL-only 首版图没有本地 Blob 可作为参考图上传，直接保留原图。
            if (!record || record.status !== 'done' || !record.blob) return record;
            const refineProviderId = String(settings.imageRefineProviderId || '').trim();
            if (!refineProviderId || !settings.imageProviders[refineProviderId]) return record;
            let dataUrl = '';
            try {
                dataUrl = await cardUtils.blobToDataUrl(record.blob);
            } catch (_) {
                return record;
            }
            if (!dataUrl) return record;
            // 在异步读取 Blob 之后统一抓取快照，确保能力判断、模型解析和实际提交使用同一份配置。
            const refineSnapshot = buildImageSnapshot(refineProviderId);
            if (!supportsImageRefineProvider(refineProviderId, refineSnapshot)) return record;
            const refineModel = resolveImageRefineModel(refineProviderId, refineSnapshot);
            publish({ status: 'running', progress: 0 });
            const refinedRecord = await imageGenerationService.generate({
                providerId: refineProviderId,
                prompt: buildImageRefineInstruction(tag, settings.imageRefinePrompt),
                tag,
                inputImage: dataUrl,
                model: refineModel,
                size: refineSnapshot.size,
                snapshot: refineSnapshot,
                fresh: true,
                purpose: 'refine',
                timeoutMs: 420000,
                signal: controller.signal,
                onProgress: progress => { if (progress && progress.status !== 'done') publish(progress); }
            });
            if (controller.signal.aborted) throw Object.assign(new Error('已取消'), { name: 'AbortError' });
            const hasDisplayableImage = Boolean(
                refinedRecord?.blob || refinedRecord?.assetId || refinedRecord?.imageUrl || refinedRecord?.displayUrl
            );
            if (refinedRecord?.status === 'done' && hasDisplayableImage) {
                return { ...refinedRecord, refined: true };
            }
            console.warn('Image refine failed or returned no image, keep base image:', refinedRecord?.error || 'empty_result');
            return record;
        };

        const startGeneratedImageTask = (tag, messageId, fresh, mode) => {
            // 流式追加正文会重建图片节点，同一条消息中未完成的任务继续使用原画风与参数。
            const { providerId, slot, snapshot, useColab } = snapshotActiveImageForTask(mode);
            const key = fresh
                ? null
                : JSON.stringify([getCurrentStoryBranchScopeId(), messageId, tag,
                    colab.ui.available ? 'android' : providerId]);
            if (key && generatedImageTasks.has(key)) return generatedImageTasks.get(key);

            const size = slot.size || slot.defaultSize || settings.imageSize || '竖图';
            const customArtists = useColab ? '' : RPHubImageProviders.resolveImageSlotCustomArtists(providerId, slot, settings.customImageArtists);
            const controller = new AbortController();
            const task = { cards: new Set(), job: { status: 'queued' }, size, providerId, transientUrl: '', controller };
            const publish = job => {
                task.job = { ...job, providerId };
                for (const card of [...task.cards]) {
                    if (!card.isConnected) {
                        releaseCardObjectUrl(card);
                        task.cards.delete(card);
                        continue;
                    }
                    if (job.status === 'done') {
                        // Reuse one transient URL per task (or final assetId) rather than leaking createObjectURL per card.
                        const transientSrc = job.blob
                            ? (task.transientUrl || (task.transientUrl = URL.createObjectURL(job.blob)))
                            : (job.imageUrl || '');
                        renderGeneratedImageState(card, { ...job, src: transientSrc });
                    } else {
                        renderGeneratedImageState(card, job);
                    }
                }
            };
            const runImageGeneration = async () => {
                // Stop here for Colab. No online prompt rewriting, moderation retries, refinement or fallback.
                if (useColab) return colab.generate(snapshot, {
                    taskKey: key || undefined, fresh: Boolean(fresh), prompt: tag, signal: controller.signal,
                    onProgress: progress => { if (progress && progress.status !== 'done') publish(progress); }
                });
                let imagePrompt = tag;
                const driver = resolveGeneratedImageDriver(providerId, slot);
                const model = String(slot.model || slot.params?.model || '').trim();
                const optimizeEnabled = slot.params?.promptOptimize !== false;
                const moderationRetryEnabled = slot.params?.promptModerationRetry !== false;
                const isGptImage = typeof driver?.isGptImageModel === 'function' && driver.isGptImageModel(model);
                const maxModerationRetries = Number(RPHubImagePromptOptimizer?.DEFAULT_MAX_MODERATION_RETRIES) || 3;
                if (optimizeEnabled && isGptImage) {
                    publish({ status: 'optimizing' });
                    const optimized = await optimizeGeneratedImagePrompt(tag, messageId, slot, customArtists, controller.signal);
                    if (controller.signal.aborted) {
                        return { status: 'failed', code: 'ABORTED', error: '已取消' };
                    }
                    if (optimized?.optimized && optimized.prompt) {
                        imagePrompt = optimized.prompt;
                    } else if (optimized?.reason && optimized.reason !== 'aborted') {
                        console.warn('GPT image prompt optimization skipped:', optimized.reason);
                    }
                }
                if (controller.signal.aborted) {
                    return { status: 'failed', code: 'ABORTED', error: '已取消' };
                }

                const generateAttempt = (promptText, useFresh) => imageGenerationService.generate({
                    providerId,
                    taskKey: key || undefined,
                    fresh: Boolean(useFresh),
                    prompt: promptText,
                    tag,
                    model: slot.model,
                    size,
                    style: slot.style,
                    customImageArtists: customArtists,
                    customArtists,
                    negativePrompt: slot.params?.negativePrompt || slot.params?.negative_prompt || undefined,
                    seed: slot.params?.seed,
                    snapshot,
                    signal: controller.signal,
                    onProgress: progress => {
                        if (progress && progress.status !== 'done') publish(progress);
                    }
                });

                const triedPrompts = new Set();
                triedPrompts.add(imagePrompt);
                publish({ status: 'running' });
                let record = await generateAttempt(imagePrompt, fresh);

                if (moderationRetryEnabled && isGptImage
                    && typeof RPHubImagePromptOptimizer?.isPolicyBlockedError === 'function'
                    && typeof RPHubImagePromptOptimizer?.rewritePromptForModeration === 'function') {
                    let attempt = 0;
                    while (attempt < maxModerationRetries
                        && !controller.signal.aborted
                        && record?.status !== 'done'
                        && RPHubImagePromptOptimizer.isPolicyBlockedError(record)) {
                        attempt += 1;
                        publish({ status: 'retrying', attempt, maxAttempts: maxModerationRetries });
                        const rewritten = await rewriteGeneratedImagePrompt({
                            tag,
                            messageId,
                            slot,
                            customArtists,
                            previousPrompt: imagePrompt,
                            rejectionReason: record?.error || '',
                            level: attempt,
                            triedPrompts,
                            signal: controller.signal
                        });
                        if (controller.signal.aborted || rewritten?.reason === 'aborted') {
                            return { status: 'failed', code: 'ABORTED', error: '已取消' };
                        }
                        if (!rewritten?.rewritten || !rewritten.prompt) {
                            if (rewritten?.reason) {
                                console.warn(`GPT image moderation rewrite level ${attempt} skipped:`, rewritten.reason);
                            }
                            if (rewritten?.reason === 'unchanged_prompt' && attempt < maxModerationRetries) {
                                continue;
                            }
                            break;
                        }
                        imagePrompt = rewritten.prompt;
                        triedPrompts.add(imagePrompt);
                        publish({ status: 'running', progress: 0 });
                        record = await generateAttempt(imagePrompt, true);
                    }
                    if (attempt > 0 && record && typeof record === 'object') {
                        record = { ...record, moderationRetries: attempt };
                    }
                }
                if (record?.status === 'done' && shouldRefineGeneratedImage(tag)) {
                    record = await refineGeneratedImageRecord(record, { tag, publish, controller });
                }
                return record;
            };
            task.promise = runImageGeneration().then(record => {
                const finalRecord = { ...record, providerId: record.providerId || providerId, size };
                if (finalRecord.status !== 'done') {
                    publish({ status: 'failed', error: finalRecord.error || '生成失败' });
                    return finalRecord;
                }
                // Update connected cards using persisted asset object URL (or transient fallback).
                if (finalRecord.assetId && finalRecord.blob) {
                    for (const card of [...task.cards]) {
                        if (card.isConnected) {
                            // Each card holds its own reference to the asset Object URL; releasing one card
                            // must not revoke the URL still used by sibling cards.
                            const assetUrl = imageObjectUrlRegistry.acquire(finalRecord.assetId, finalRecord.blob);
                            renderGeneratedImageState(card, {
                                status: 'done', id: finalRecord.id, assetId: finalRecord.assetId, src: assetUrl
                            });
                        }
                    }
                } else {
                    publish(finalRecord);
                }
                task.job = finalRecord;
                return finalRecord;
            }).catch(error => {
                const job = { status: 'failed', error: RPHubImageGeneration.sanitizeError(error, [snapshot.key]), providerId };
                publish(job);
                return job;
            }).finally(() => {
                // Once cards have switched to persisted assetId URLs, the shared transient blob URL can be freed.
                if (task.transientUrl && task.job?.assetId) {
                    try { URL.revokeObjectURL(task.transientUrl); } catch (_) { }
                    task.transientUrl = '';
                }
                task.cards.clear();
                if (key) generatedImageTasks.delete(key);
            });
            if (key) generatedImageTasks.set(key, task);
            return task;
        };

        const loadGeneratedImageCard = async (card, rerollTag, mode = colab.ui.prefs.mode) => {
            const row = card.closest('[data-chat-index]');
            const message = chatHistory.value[row?.dataset.chatIndex];
            if (!message) return { status: 'failed', error: '消息不存在' };
            const index = helperTextMode.value && card.dataset.imageSourceIndex !== undefined
                ? Number(card.dataset.imageSourceIndex) : [...row.querySelectorAll('.generated-image-card')].indexOf(card);
            const tag = rerollTag ?? card.dataset.imageTag;
            const saved = message.generatedImages?.[index];
            // Never load history belonging to a different provider with the active provider's credentials.
            const reuse = !rerollTag && saved?.tag === tag;
            const size = reuse ? (saved.size || '竖图') : mode === 'colab' ? colab.ui.prefs.size
                : (settings.imageProviders[settings.imageProviderId]?.size || settings.imageSize || '竖图');
            const savedDims = reuse ? normalizeImageDimensions(saved?.width, saved?.height) : null;
            const explicitSizeMatch = String(size || '').trim().match(/^(\d+)\s*[x×*]\s*(\d+)$/i);
            const explicitDims = explicitSizeMatch ? normalizeImageDimensions(explicitSizeMatch[1], explicitSizeMatch[2]) : null;
            if (savedDims) {
                card.style.aspectRatio = `${savedDims.width} / ${savedDims.height}`;
            } else if (String(size || '').trim().toLowerCase() === 'auto') {
                card.style.aspectRatio = '1';
            } else if (explicitDims) {
                card.style.aspectRatio = `${explicitDims.width} / ${explicitDims.height}`;
            } else {
                card.style.aspectRatio = size === '横图' ? '1216 / 832' : size === '方图' ? '1' : '832 / 1216';
            }
            if (reuse) {
                if (saved.providerId === 'colab' && saved.status === 'failed') {
                    renderGeneratedImageState(card, { status: 'failed', error: saved.error || 'Colab 未完成，请手动重绘' });
                    return saved;
                }
                return renderSavedGeneratedImage(card, saved);
            }

            card.querySelector('img')?.setAttribute('alt', '');
            const animationTime = performance.now();
            card.querySelector('.generated-image-spinner')?.style.setProperty('animation-delay', '-' + (animationTime % 2000) + 'ms');
            card.querySelector('.generated-image-spinner-path')?.style.setProperty('animation-delay', '-' + (animationTime % 1500) + 'ms');
            const task = startGeneratedImageTask(tag, message.id || row.dataset.chatIndex, !!rerollTag, mode);
            task.cards.add(card);
            card.dataset.imageJobState = 'loading';
            card.classList.add('is-generating');
            card.classList.remove('is-generation-error');
            renderGeneratedImageState(card, task.job || { status: 'queued' });

            const result = await task.promise;
            if (result.status !== 'done' && task.providerId === 'colab' && !rerollTag
                && chatHistory.value[row.dataset.chatIndex] === message && message.generatedImages?.[index] === saved
                && (card.isConnected || message.content.includes(tag))) {
                // A remount, reload or change of default must not send a failed Colab prompt online.
                message.generatedImages ??= [];
                message.generatedImages[index] = {
                    providerId: 'colab', status: 'failed', tag, size: task.size,
                    error: result.error || 'Colab 未完成，请手动重绘'
                };
                scheduleChatHistorySave();
            }
            if (result.status === 'done' && chatHistory.value[row.dataset.chatIndex] === message
                && message.generatedImages?.[index] === saved && (card.isConnected || message.content.includes(tag))) {
                // Persist sanitized metadata only (assetId + token-free URL, never blob or credentials).
                const clean = imageGenerationService.sanitizeImageRecord(result);
                delete clean.blob;
                delete clean.displayUrl;
                const recordToSave = {
                    tag,
                    size: task.size,
                    id: result.id || clean.remoteJobId || '',
                    status: 'done',
                    imageUrl: clean.imageUrl || '',
                    providerId: result.providerId || task.providerId
                };
                if (clean.assetId) recordToSave.assetId = clean.assetId;
                if (clean.model) recordToSave.model = clean.model;
                const resultDims = normalizeImageDimensions(result.width ?? clean.width, result.height ?? clean.height);
                if (resultDims) {
                    recordToSave.width = resultDims.width;
                    recordToSave.height = resultDims.height;
                }
                message.generatedImages ??= [];
                message.generatedImages[index] = recordToSave;
                scheduleChatHistorySave();
            }
            return result;
        };

        const hydrateGeneratedImages = (root) => {
            const cards = root.matches('.generated-image-card[data-image-tag]')
                ? [root]
                : [...root.querySelectorAll('.generated-image-card[data-image-tag]')];
            cards.forEach(card => {
                if (!card.dataset.imageJobState) loadGeneratedImageCard(card);
            });
        };

        watch(chatContainer, (container) => {
            historyRowObserver?.disconnect();
            historyRowObserver = null;
            generatedImageObserver?.disconnect();
            if (!container) return;
            generatedImageObserver = new MutationObserver(records => {
                records.forEach(record => {
                    record.removedNodes.forEach(releaseRemovedCardObjectUrls);
                    record.addedNodes.forEach(node => {
                        if (node.nodeType === Node.ELEMENT_NODE) hydrateGeneratedImages(node);
                    });
                });
            });
            generatedImageObserver.observe(container, { childList: true, subtree: true });
            hydrateGeneratedImages(container);
        });

        // Keep the original offsets for rerolls, even when helper state or examples precede a picture.
        const helperImageMatches = text => cardUtils.findUnprotectedMatches(text.replace(
            /```[\s\S]*?(?:```|$)|`[^`\r\n]*`|~~~[\s\S]*?(?:~~~|$)|<(updatevariable|initvar|pre|code)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
            block => '\n'.repeat(block.length)), getImageTagRegex()).filter(match => match[1].trim());

        const handleGeneratedImageReroll = async (event, messageIndex) => {
            const button = event.target.closest('.generated-image-reroll');
            if (!button) return;
            event.preventDefault();
            event.stopPropagation();
            if (isConversationBusy.value) {
                showToast('请等待当前回复完成后再重新生成图片', 'warning');
                return;
            }

            const card = button.closest('.generated-image-card');
            const cards = [...event.currentTarget.querySelectorAll('.generated-image-card')];
            const imageIndex = cards.indexOf(card);
            const message = chatHistory.value[messageIndex];
            const sourceText = String(message?.content || '');
            const imageMatches = helperTextMode.value ? helperImageMatches(sourceText)
                : cardUtils.findUnprotectedMatches(sourceText, getImageTagRegex());
            const imageMatch = imageMatches[helperTextMode.value ? Number(card.dataset.imageSourceIndex) : imageIndex];
            if (!message || imageIndex < 0 || !imageMatch) return;
            if (helperTextMode.value && replaceUserNamePlaceholder(imageMatch[1]) !== card.dataset.imageTag) return;
            if (card.classList.contains('is-rerolling')) return;
            if (card.classList.contains('is-generating') && !card.classList.contains('is-generation-error')) {
                showToast('请等待当前图片生成完成', 'info');
                return;
            }

            const mode = await colab.choose();
            if (!mode || isConversationBusy.value || !card.isConnected || message !== chatHistory.value[messageIndex]
                || message.content !== sourceText) return;
            const tags = imageMatch[1].split(',').map(tag => tag.trim()).filter(Boolean);
            if (!tags.length || (tags.length < 2 && mode !== 'colab')) {
                showToast('提示词太短，无法重新生成', 'warning');
                return;
            }
            if (tags.length > 1) {
                const swapIndex = Math.floor(Math.random() * (tags.length - 1));
                [tags[swapIndex], tags[swapIndex + 1]] = [tags[swapIndex + 1], tags[swapIndex]];
            }
            const newTag = tags.join(', ');
            const updatedToken = `image###${newTag}###`;
            const updatedContent = sourceText.slice(0, imageMatch.index)
                + updatedToken
                + sourceText.slice(imageMatch.index + imageMatch[0].length);
            const originalContent = message.content;
            const finishLoading = () => {
                card.classList.remove('is-rerolling');
                button.disabled = false;
            };
            card.classList.add('is-rerolling');
            button.disabled = true;

            const job = await loadGeneratedImageCard(card, helperTextMode.value ? replaceUserNamePlaceholder(newTag) : newTag, mode);
            if (job.status === 'done') {
                if (chatHistory.value[messageIndex] !== message || message.content !== originalContent) {
                    finishLoading();
                    return;
                }
                message.content = updatedContent;
                message.shouldAnimate = false;
                scheduleChatHistorySave();
                showToast('已重新生成图片', 'success');
                nextTick(finishLoading);
                return;
            }
            finishLoading();
        };

        watch(isAutoImageGenEnabled, enabled => {
            if (!enabled) return;
            const regex = regexScripts.value.find(isImageScript);
            if (regex) regex.enabled = true;
            else enforceSpecialRules();
        });

        const normalizeV5ImageStyle = (model, style) =>
            (model === 'nai-diffusion-5-full' && style)
                ? RPHubImageProviders.normalizeNaiStyleKey(style, model)
                : style;
        // Keep legacy mirror fields (imageModel/imageStyle/customImageArtists/imageSize) compatible with the sta1n-nai slot.
        let syncingSta1nMirror = false;
        watch(() => [settings.imageModel, settings.imageStyle, settings.customImageArtists, settings.imageSize], ([model, style, artists, size]) => {
            if (syncingSta1nMirror) return;
            const slot = settings.imageProviders['sta1n-nai'];
            if (!slot) return;
            syncingSta1nMirror = true;
            try {
                const effectiveModel = model || slot.model;
                if (model && slot.model !== model) slot.model = model;
                const safeStyle = normalizeV5ImageStyle(effectiveModel, style);
                if (style && settings.imageStyle !== safeStyle) settings.imageStyle = safeStyle;
                if (safeStyle && slot.style !== safeStyle) slot.style = safeStyle;
                if (artists !== undefined && slot.customImageArtists !== artists) slot.customImageArtists = artists || '';
                if (size && slot.size !== size) slot.size = size;
            } finally { syncingSta1nMirror = false; }
        });
        watch(() => [settings.imageProviders['sta1n-nai']?.model, settings.imageProviders['sta1n-nai']?.style,
            settings.imageProviders['sta1n-nai']?.customImageArtists, settings.imageProviders['sta1n-nai']?.size], ([model, style, artists, size]) => {
            if (syncingSta1nMirror) return;
            syncingSta1nMirror = true;
            try {
                if (model && settings.imageModel !== model) settings.imageModel = model;
                const safeStyle = normalizeV5ImageStyle(model || settings.imageModel, style || settings.imageStyle);
                if (safeStyle && settings.imageStyle !== safeStyle) settings.imageStyle = safeStyle;
                const sta1nSlot = settings.imageProviders['sta1n-nai'];
                if (sta1nSlot && safeStyle && sta1nSlot.style !== safeStyle) sta1nSlot.style = safeStyle;
                if (artists !== undefined && settings.customImageArtists !== artists) settings.customImageArtists = artists || '';
                if (size && settings.imageSize !== size) settings.imageSize = size;
            } finally { syncingSta1nMirror = false; }
        });

        // Normalize unsupported V5 preset styles on the active slot so the dropdown and request match.
        watch(() => [
            activeImageProviderConfig.value?.model,
            activeImageProviderConfig.value?.driver,
            activeImageProviderConfig.value?.style
        ], ([model, driver, style]) => {
            const slot = activeImageProviderConfig.value;
            if (!slot) return;
            if (!String(model || '').includes('nai-diffusion-5')) return;
            if (!style) return;
            const normalizedStyle = RPHubImageProviders.normalizeNaiStyleKey(slot.style, slot.model || model);
            if (normalizedStyle !== slot.style) {
                slot.style = normalizedStyle;
                slot.stylePresetExplicit = true;
            }
        }, { flush: 'sync' });

        watch(imageProviderKeys, () => {
            scheduleImageProviderKeysSave();
        }, { deep: true });

        watch(() => settings.imageStyle, style => {
            if (isAutoImageGenEnabled.value) {
                const name = imageStyleOptions.find(option => option.value === style)?.label || imageStyleOptions[0].label;
                showToast('生图风格已切换：' + name, 'success');
            }
        });

        watch(() => settings.imageModel, imageModel => {
            if (imageModel === 'nai-diffusion-5-full' && normalizeV5ImageStyle(imageModel, settings.imageStyle) !== settings.imageStyle) {
                settings.imageStyle = normalizeV5ImageStyle(imageModel, settings.imageStyle);
            }
            const sta1nSlot = settings.imageProviders['sta1n-nai'];
            if (sta1nSlot && imageModel === 'nai-diffusion-5-full' && normalizeV5ImageStyle(imageModel, sta1nSlot.style) !== sta1nSlot.style) {
                sta1nSlot.style = normalizeV5ImageStyle(imageModel, sta1nSlot.style);
            }
            if (isAutoImageGenEnabled.value) showToast('生图版本已切换：' + getImageModelName(imageModel), 'success');
        }, { flush: 'sync' });

        watch(() => settings.imageSize, size => {
            if (isAutoImageGenEnabled.value) showToast('生图比例已切换：' + size, 'success');
        });

        watch(() => settings.imageGenCount, () => {
            enforceSpecialRules();
        });

        // Debounce function
        const debounce = (fn, delay) => {
            let timeoutId;
            return (...args) => {
                clearTimeout(timeoutId);
                timeoutId = setTimeout(() => fn(...args), delay);
            };
        };

        // Debounced Save
        const debouncedSave = debounce(() => {
            saveData({ saveChat: false, saveCharacters: false });
        }, 1000);
        const debouncedCharacterSave = debounce(() => {
            saveCharactersNow().catch(error => console.error('Save characters failed:', error));
        }, 1000);
        let suspendCharacterAutoSave = false;

        // Watch for changes to auto-save
        watch(() => characters.value.map(char => [
            char,
            char?.uuid,
            char?.favoriteAt,
            char?.worldInfo,
            char?.regexScripts,
            char?.uiTemplates,
            char?.recentGenerationTimes
        ]), () => {
            if (_initComplete && !suspendCharacterAutoSave) debouncedCharacterSave();
        });
        watch([settings, presets, regexScripts, globalRegexScripts, worldInfo, globalWorldInfo, globalUiTemplates, activeTools, user, recentGenerationTimes], () => {
            if (!_initComplete) return;
            debouncedSave();
        }, { deep: true });

        // Watch chat history length only so large histories do not get traversed on load.
        // Message edits and generation completion still call saveData/saveChatHistoryNow directly.
        watch(() => chatHistory.value.length, () => {
            if (_isApplyingCharacterScopedData) return;
            scheduleChatHistorySave();
        });

        // --- Computed ---
        const currentCharacter = computed(() => {
            return currentCharacterIndex.value >= 0 ? characters.value[currentCharacterIndex.value] : null;
        });
        const helperTextMode = computed(() => cardUtils.hasHelperScripts(currentCharacter.value));
        // PNG 角色卡的头像连同整张卡的数据一起保存，可达十几 MB。界面显示改用短的 blob 地址，
        // 否则每次重绘背景样式、每新建一个消息头像，浏览器都要重新解析整段 data URL。
        let avatarDisplayCache = { source: '', url: '' };
        const currentCharacterAvatar = computed(() => {
            const source = currentCharacter.value?.avatar || defaultAvatar;
            const comma = source.indexOf(',');
            if (source.length < 1e6 || !/^data:[^,]*;base64$/.test(source.slice(0, comma))) return source;
            if (avatarDisplayCache.source !== source) {
                if (avatarDisplayCache.url) URL.revokeObjectURL(avatarDisplayCache.url);
                try {
                    const binary = atob(source.slice(comma + 1));
                    const bytes = new Uint8Array(binary.length);
                    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                    const type = source.slice(5, comma).split(';')[0];
                    avatarDisplayCache = { source, url: URL.createObjectURL(new Blob([bytes], { type })) };
                } catch (_) {
                    avatarDisplayCache = { source, url: source };
                }
            }
            return avatarDisplayCache.url;
        });
        const scopeOptions = computed(() => [
            { value: 'character', label: '绑定当前角色卡', disabled: !currentCharacter.value },
            { value: 'global', label: '全局生效' }
        ]);

        const normalizeRegexScript = (script = {}, fallbackScope = 'character') => (
            cardUtils.normalizeRegexScript(script, { fallbackScope, systemNames: systemRegexNames })
        );

        const toRegexExportEntry = (script = {}, fallbackScope = 'character') => (
            cardUtils.toRegexExportEntry(normalizeRegexScript(script, fallbackScope))
        );

        const combineRegexScriptsForCharacter = (char = currentCharacter.value) => {
            const globalScripts = JSON.parse(JSON.stringify(globalRegexScripts.value))
                .map(script => normalizeRegexScript(script, 'global'));
            const characterScripts = Array.isArray(char?.regexScripts)
                ? JSON.parse(JSON.stringify(char.regexScripts)).map(script => normalizeRegexScript(script, 'character')).filter(script => script.scope !== 'global')
                : [];
            regexScripts.value = [...globalScripts, ...characterScripts];
        };

        const finishApplyingCharacterScopedData = () => {
            nextTick(() => {
                _isApplyingCharacterScopedData = false;
            });
        };

        const toUiTemplateExportEntry = (template = {}) => {
            const normalized = normalizeUiTemplate(template);
            return cardUtils.toUiTemplateExportEntry(normalized);
        };

        const ensureCurrentUiTemplates = () => {
            if (!currentCharacter.value) return [];
            if (!Array.isArray(currentCharacter.value.uiTemplates)) currentCharacter.value.uiTemplates = [];
            if (currentCharacter.value.uiTemplates.some(template => template.scope !== 'character' || !template.id)) {
                currentCharacter.value.uiTemplates = currentCharacter.value.uiTemplates.map(template => normalizeUiTemplate({ ...template, scope: 'character' }));
            }
            return currentCharacter.value.uiTemplates;
        };

        const ensureGlobalUiTemplates = () => {
            if (globalUiTemplates.value.some(template => template.scope !== 'global' || !template.id)) {
                globalUiTemplates.value = globalUiTemplates.value.map(template => normalizeUiTemplate({ ...template, scope: 'global' }));
            }
            return globalUiTemplates.value;
        };

        const getUiTemplateListByScope = (scope) => scope === 'global' ? ensureGlobalUiTemplates() : ensureCurrentUiTemplates();

        const currentUiTemplates = computed(() => [
            ...ensureGlobalUiTemplates(),
            ...ensureCurrentUiTemplates()
        ].map((template, index) => ({ template, index }))
            .sort((a, b) => (Number(b.template.order) || 0) - (Number(a.template.order) || 0) || a.index - b.index)
            .map(item => item.template));
        const activeUiTemplates = computed(() => currentUiTemplates.value.filter(t => t.enabled !== false));
        const isUiTemplateAnalysisEnabled = () => settings.uiTemplateEnabled
            && settings.uiTemplateMainModelAnalysis
            && activeUiTemplates.value.length > 0;

        const handleUiTemplateClick = (event) => {
            const trigger = event.target?.closest?.('[data-slash]');
            if (!trigger) return;
            const command = trigger.getAttribute('data-slash');
            if (!command) return;
            event.preventDefault();
            event.stopPropagation();
            window.triggerSlash(command);
        };

        const renderEditingUiTemplatePreview = () => {
            let variableState = editingUiTemplate.data.previewVariableState || {};
            try {
                variableState = JSON.parse(editingUiTemplate.data.variableStateText || '{}');
            } catch (e) {
                // 预览里 JSON 写错时，先沿用打开弹窗时的变量，避免整个弹窗空掉。
            }
            return renderUiTemplateHtml({
                htmlTemplate: editingUiTemplate.data.htmlTemplate,
                variableState
            });
        };

        const getLastAssistantMessage = () => chatHistory.value.findLast(msg => msg && msg.role === 'assistant');
        const summarizeUiTemplateFailure = (reason) => {
            const text = String(reason || 'UI模板变量校验失败').replace(/\s+/g, ' ').trim();
            return text.length > 800 ? `${text.slice(0, 797)}...` : text;
        };
        const buildMainModelUiTemplateUpdatePrompt = () => {
            if (!settings.uiTemplateEnabled || !settings.uiTemplateMainModelAnalysis) return '';
            const templates = activeUiTemplates.value;
            if (!templates.length) return '';

            const templatePayload = templates.map(template => ({
                id: template.id,
                name: template.name || 'UI模板',
                currentVariables: template.variableState || {},
                variableSchema: template.variableSchema || ''
            }));

            return replaceUserNamePlaceholder(BUILTIN_PROMPTS.buildMainModelUiTemplatePrompt({
                templatePayload,
                userName: user.name
            }));
        };

        const applyMainModelUiTemplateUpdates = (targetMessage, model = settings.model) => {
            const templates = activeUiTemplates.value;
            if (!settings.uiTemplateEnabled || !settings.uiTemplateMainModelAnalysis || !targetMessage || !templates.length) {
                return { handled: false, changed: false };
            }
            delete targetMessage.uiTemplateAnalysisFailure;
            const recordFailure = (reason) => {
                const summary = summarizeUiTemplateFailure(reason);
                targetMessage.uiTemplateAnalysisFailure = {
                    summary,
                    reason: summary,
                    sourceMessageId: targetMessage.id || null
                };
                failUiTemplateAnalysis('变量分析失败，下次请求将自动修正', targetMessage.id || null);
                console.warn('[UI模板] 主模型变量分析失败:', summary);
                return { handled: true, changed: false };
            };
            const match = findUiTemplateUpdateBlock(targetMessage.content);
            if (!match) {
                const missingTemplates = templates
                    .map(template => `模板“${template.name || '未命名'}”（ID：${template.id}）`)
                    .join('；');
                return recordFailure(`未输出UI模板变量块：${missingTemplates}`);
            }

            let updates = [];
            try {
                const updateContent = match[1];
                const parsed = parseUiTemplateUpdates(updateContent, templates);
                updates = normalizeUiTemplateUpdateList(parsed, templates);
            } catch (e) {
                const reason = e instanceof SyntaxError
                    ? `变量块格式错误：${e.message}`
                    : e.message;
                return recordFailure(reason);
            }

            const targetMessageIndex = chatHistory.value.findIndex(msg => msg === targetMessage || (targetMessage.id && msg.id === targetMessage.id));
            const turn = targetMessageIndex >= 0 ? getAssistantTurnAtIndex(targetMessageIndex) : null;
            let changedFieldCount = 0;
            updates.forEach(update => {
                const targets = update?.id
                    ? activeUiTemplates.value.filter(template => template.id === update.id)
                    : (activeUiTemplates.value.length === 1 ? [activeUiTemplates.value[0]] : []);
                targets.forEach(template => {
                    const result = applyUiTemplateUpdateListToTemplate(template, [update], { model, turn, source: 'main_model' });
                    if (result.changed) {
                        changedFieldCount += result.fieldCount;
                    }
                });
            });

            attachUiTemplateBlocksToLastAssistant({ targetMessageId: targetMessage.id });

            if (changedFieldCount > 0) {
                saveGlobalUiTemplateRuntimeForCharacter();
                saveData({ saveMemories: false });
                markUiTemplateStatus('success', `更新 ${changedFieldCount} 项`, targetMessage.id || null);
                return { handled: true, changed: true };
            }

            markUiTemplateStatus('skipped', '无变化', targetMessage.id || null);
            return { handled: true, changed: false };
        };

        const appendPendingUiTemplateCorrection = (messageList) => {
            if (!settings.uiTemplateEnabled || !settings.uiTemplateMainModelAnalysis) return;

            let failureMessage = null;
            let failureIndex = -1;
            for (let index = chatHistory.value.length - 1; index >= 0; index--) {
                const message = chatHistory.value[index];
                if (message?.role === 'assistant' && message.uiTemplateAnalysisFailure) {
                    failureMessage = message;
                    failureIndex = index;
                    break;
                }
            }
            if (!failureMessage) return;

            let userIndex = -1;
            for (let index = chatHistory.value.length - 1; index > failureIndex; index--) {
                if (chatHistory.value[index]?.role === 'user') {
                    userIndex = index;
                    break;
                }
            }
            if (userIndex < 0) return;

            const target = messageList.findLast(message => (
                message?.role === 'user'
                && Array.isArray(message._sourceIndexes)
                && message._sourceIndexes.includes(userIndex)
            ));
            if (!target) return;

            const userMessage = chatHistory.value[userIndex];
            const failure = failureMessage.uiTemplateAnalysisFailure;
            const correctionPrompt = BUILTIN_PROMPTS.buildMainModelUiTemplateCorrectionPrompt({
                failureSummary: failure.summary || summarizeUiTemplateFailure(failure.reason),
                failureReason: failure.reason
            });
            userMessage.uiTemplateCorrection = {
                summary: failure.summary || summarizeUiTemplateFailure(failure.reason),
                sourceMessageId: failure.sourceMessageId || failureMessage.id || null
            };
            delete failureMessage.uiTemplateAnalysisFailure;
            scheduleChatHistorySave();
            target.content = `${correctionPrompt}\n\n${String(target.content || '').trimStart()}`;
        };

        const removeOrphanedUiTemplateCorrections = () => {
            const messageIds = new Set(chatHistory.value.map(message => message?.id).filter(Boolean));
            chatHistory.value.forEach(message => {
                const sourceMessageId = message?.uiTemplateCorrection?.sourceMessageId;
                if (sourceMessageId && !messageIds.has(sourceMessageId)) {
                    delete message.uiTemplateCorrection;
                }
            });
        };

        const attachUiTemplateBlocksToLastAssistant = ({ excludeTemplateIds = new Set(), targetMessageId = null } = {}) => {
            const targetMessage = targetMessageId
                ? chatHistory.value.find(msg => msg && msg.role === 'assistant' && msg.id === targetMessageId)
                : getLastAssistantMessage();
            if (!targetMessage) return false;
            const top = activeUiTemplates.value
                .filter(template => template.placement === 'top' && !excludeTemplateIds.has(template.id))
                .map(renderUiTemplateHtml)
                .filter(Boolean);
            const bottom = activeUiTemplates.value
                .filter(template => template.placement === 'bottom' && !excludeTemplateIds.has(template.id))
                .map(renderUiTemplateHtml)
                .filter(Boolean);
            targetMessage.uiTemplateBlocks = {
                top,
                bottom,
                updatedAt: Date.now()
            };
            return top.length > 0 || bottom.length > 0;
        };

        const getAssistantTurnAtIndex = (index) => {
            const normalizedIndex = Math.max(0, Math.min(index, chatHistory.value.length - 1));
            return getConversationTurnAtIndex(normalizedIndex);
        };

        const buildUiTemplateStateAtTurn = (template, turn) => {
            let state = cloneUiObject(inferInitialUiTemplateState(template));
            const logs = Array.isArray(template.changeLog)
                ? template.changeLog
                    .filter(log => Number(log.turn || 0) <= turn)
                    .sort((a, b) => (a.turn || 0) - (b.turn || 0) || (a.time || 0) - (b.time || 0))
                : [];
            logs.forEach(log => {
                Object.entries(log.changes || {}).forEach(([key, change]) => {
                    if (change && Object.prototype.hasOwnProperty.call(change, 'to')) {
                        state = setUiTemplateValue(state, key, change.to);
                    }
                });
            });
            return state;
        };

        const UI_TEMPLATE_CONTEXT_OPEN_TAG = '<ui_template_state_context>';
        const UI_TEMPLATE_CONTEXT_CLOSE_TAG = '</ui_template_state_context>';

        const stripUiTemplateContextInjection = (text) => String(text || '')
            .replace(/<ui_template_state_context>[\s\S]*?<\/ui_template_state_context>/gi, '')
            .replace(/<ui_template_state_context>[\s\S]*$/gi, '');

        const stripNextResponsePrompt = (text) => String(text || '')
            .replace(/<next_response>[\s\S]*?<\/next_response>/gi, '')
            .replace(/<next_response>[\s\S]*$/gi, '');
        // 正文里的记忆引用 [M12] 只给界面展示，发回模型、做总结、检索和复制时去掉。
        const stripMemoryCitations = (text) => String(text || '').replace(/\[M\d{1,6}\]/g, '');

        const buildUiTemplateContextSystemPrompt = () => {
            if (!settings.uiTemplateEnabled || !settings.uiTemplateInjectContext || settings.uiTemplateMainModelAnalysis) return '';
            const referenceTurn = chatRoundStats.value.turns;
            if (referenceTurn <= 0) return '';

            const sections = activeUiTemplates.value
                .map(template => {
                    const state = buildUiTemplateStateAtTurn(template, referenceTurn);
                    if (!state || Object.keys(state).length === 0) return null;
                    const title = escapeXmlAttribute(template.name || template.id || 'UI模板');
                    return [
                        `  <template_state name="${title}">`,
                        indentXmlText(JSON.stringify(state, null, 2), 4),
                        '  </template_state>'
                    ].join('\n');
                })
                .filter(Boolean);

            if (!sections.length) return '';
            return [
                UI_TEMPLATE_CONTEXT_OPEN_TAG,
                `  <description>${BUILTIN_PROMPTS.uiTemplateContextDescription}</description>`,
                ...sections,
                UI_TEMPLATE_CONTEXT_CLOSE_TAG
            ].join('\n');
        };

        const rebuildUiTemplateStateFromLogs = (template, remainingLogs) => {
            let rebuilt = cloneUiObject(inferInitialUiTemplateState(template));
            [...remainingLogs]
                .sort((a, b) => (a.turn || 0) - (b.turn || 0) || (a.time || 0) - (b.time || 0))
                .forEach(log => {
                    Object.entries(log.changes || {}).forEach(([key, change]) => {
                        if (change && Object.prototype.hasOwnProperty.call(change, 'to')) {
                            rebuilt = setUiTemplateValue(rebuilt, key, change.to);
                        }
                    });
                });
            template.variableState = rebuilt;
        };

        const pruneUiTemplateChangesFromTurn = (turn) => {
            if (!Number.isFinite(turn) || turn < 1) return { logs: 0, blocks: 0 };
            let removedLogs = 0;
            currentUiTemplates.value.forEach(template => {
                const allLogs = Array.isArray(template.changeLog) ? template.changeLog : [];
                const remainingLogs = allLogs.filter(log => (log.turn || 0) < turn);
                removedLogs += allLogs.length - remainingLogs.length;
                if (allLogs.length !== remainingLogs.length) {
                    rebuildUiTemplateStateFromLogs(template, remainingLogs);
                    template.changeLog = remainingLogs;
                }
            });

            let removedBlocks = 0;
            const snapshot = buildConversationTurnSnapshot();
            const blockMessageIndexes = new Set();
            snapshot.turns.forEach(turnInfo => {
                if ((turnInfo.turn || 0) < turn) return;
                turnInfo.sourceIndexes.forEach(sourceIndex => blockMessageIndexes.add(sourceIndex));
            });
            blockMessageIndexes.forEach(msgIndex => {
                const msg = chatHistory.value[msgIndex];
                if (msg?.role === 'assistant' && msg.uiTemplateBlocks) {
                    delete msg.uiTemplateBlocks;
                    removedBlocks++;
                }
            });

            if (uiTemplateUpdateStatus.targetMessageId) {
                const targetStillExists = chatHistory.value.some(msg => msg.id === uiTemplateUpdateStatus.targetMessageId);
                if (!targetStillExists) {
                    abortUiTemplateUpdate(uiTemplateUpdateStatus.targetMessageId);
                }
            }

            return { logs: removedLogs, blocks: removedBlocks };
        };

        const resetUiTemplateRuntimeState = () => {
            abortUiTemplateUpdate();
            currentUiTemplates.value.forEach(template => {
                template.variableState = cloneUiObject(template.initialVariableState || {});
                template.changeLog = [];
            });
            saveGlobalUiTemplateRuntimeForCharacter();
            chatHistory.value.forEach(msg => {
                if (msg.uiTemplateBlocks) delete msg.uiTemplateBlocks;
            });
            markUiTemplateStatus('idle', '待命');
        };

        const getUiTemplateRuntimeKey = (char = currentCharacter.value, branchId = activeStoryBranchId.value) => (
            getStoryBranchScopeId(char?.uuid, branchId)
        );

        const getUiTemplatesForRuntime = (char = currentCharacter.value) => [
            ...ensureGlobalUiTemplates(),
            ...(Array.isArray(char?.uiTemplates) ? char.uiTemplates : [])
        ];

        const saveGlobalUiTemplateRuntimeForCharacter = (
            char = currentCharacter.value,
            branchId = activeStoryBranchId.value
        ) => {
            const key = getUiTemplateRuntimeKey(char, branchId);
            if (!key) return;
            getUiTemplatesForRuntime(char).forEach(template => {
                if (!template.runtimeByCharacter || typeof template.runtimeByCharacter !== 'object') {
                    template.runtimeByCharacter = {};
                }
                template.runtimeByCharacter[key] = {
                    variableState: cloneUiObject(template.variableState || template.initialVariableState || {}),
                    changeLog: Array.isArray(template.changeLog) ? JSON.parse(JSON.stringify(template.changeLog)) : []
                };
            });
        };

        const loadGlobalUiTemplateRuntimeForCharacter = (char = currentCharacter.value) => {
            const key = getUiTemplateRuntimeKey(char);
            getUiTemplatesForRuntime(char).forEach(template => {
                const runtime = key && template.runtimeByCharacter ? template.runtimeByCharacter[key] : null;
                const legacyCharacterState = activeStorySessionId.value === STORY_SESSION_MAIN_ID
                    && activeStoryBranchId.value === STORY_BRANCH_MAIN_ID && template.scope === 'character';
                template.variableState = cloneUiObject(runtime?.variableState
                    || (legacyCharacterState ? template.variableState : null)
                    || template.initialVariableState
                    || {});
                const changeLog = runtime?.changeLog || (legacyCharacterState ? template.changeLog : []);
                template.changeLog = Array.isArray(changeLog) ? JSON.parse(JSON.stringify(changeLog)) : [];
            });
            markUiTemplateStatus('idle', '待命');
        };

        const getCharacterFavoriteTime = (char) => {
            const time = Number(char?.favoriteAt || 0);
            return Number.isFinite(time) && time > 0 ? time : 0;
        };

        const isCharacterFavorite = (char) => getCharacterFavoriteTime(char) > 0;

        const filteredCharacters = computed(() => {
            let result = characters.value.map((char, originalIndex) => ({ char, originalIndex }));

            if (characterSearchQuery.value) {
                const query = characterSearchQuery.value.toLowerCase();
                result = result.filter(({ char }) =>
                    String(char.name || '').toLowerCase().includes(query) ||
                    String(char.description || '').toLowerCase().includes(query)
                );
            }

            // Favorites stay on top, with the most recently favorited first.
            result.sort((a, b) => {
                const favoriteDiff = getCharacterFavoriteTime(b.char) - getCharacterFavoriteTime(a.char);
                if (favoriteDiff !== 0) return favoriteDiff;
                const timeA = a.char.createdAt || 0;
                const timeB = b.char.createdAt || 0;
                if (timeB !== timeA) return timeB - timeA;
                // Fallback to UUID if timestamps are missing or identical
                return (b.char.uuid || '').localeCompare(a.char.uuid || '');
            });

            return result;
        });

        const displayedCharacters = computed(() => {
            return filteredCharacters.value.slice(0, characterDisplayLimit.value).map(({ char, originalIndex }) => ({
                originalIndex,
                uuid: char.uuid,
                name: char.name,
                avatar: char.avatar,
                favoriteAt: char.favoriteAt,
                worldInfoCount: getCharacterWICount(char),
                regexCount: getCharacterRegexCount(char)
            }));
        });

        const loadMoreCharacters = () => {
            characterDisplayLimit.value += 8;
        };

        const resetChatRenderWindow = () => {
            historyRowObserver?.disconnect();
            chatRenderLimit.value = CHAT_RENDER_INITIAL_LIMIT;
            isChatTopUnlockArmed = true;
        };

        const hiddenChatMessageCount = computed(() => Math.max(0, chatHistory.value.length - chatRenderLimit.value));

        const displayedChatMessages = computed(() => {
            const startIndex = hiddenChatMessageCount.value;
            return chatHistory.value.slice(startIndex).map((msg, offset) => ({
                msg,
                index: startIndex + offset
            }));
        });

        const getChatScrollAnchor = () => {
            const container = chatContainer.value;
            const elements = (messageElements.value || [])
                .filter(el => el && el.dataset && el.dataset.chatIndex)
                .sort((a, b) => Number(a.dataset.chatIndex) - Number(b.dataset.chatIndex));
            if (!container || elements.length === 0) return null;

            const containerTop = container.getBoundingClientRect().top;
            const anchorElement = elements.find(el => el.getBoundingClientRect().bottom >= containerTop + 8) || elements[0];

            return {
                index: anchorElement.dataset.chatIndex,
                topOffset: anchorElement.getBoundingClientRect().top - containerTop
            };
        };

        const restoreChatScrollAnchor = async (anchor, scrollSnapshot = null) => {
            const container = chatContainer.value;
            if (!container) return;

            await nextTick();

            const restoreByHeight = () => {
                if (!scrollSnapshot) return;
                container.scrollTop = scrollSnapshot.scrollTop + (container.scrollHeight - scrollSnapshot.scrollHeight);
                markProgrammaticChatScroll(container);
            };

            if (!anchor) {
                restoreByHeight();
                return;
            }

            const anchorElement = container.querySelector(`[data-chat-index="${anchor.index}"]`);
            if (!anchorElement) {
                restoreByHeight();
                return;
            }

            const containerTop = container.getBoundingClientRect().top;
            const newTopOffset = anchorElement.getBoundingClientRect().top - containerTop;
            container.scrollTop += newTopOffset - anchor.topOffset;
            markProgrammaticChatScroll(container);
        };

        const loadEarlierChatMessages = async (batchSize = CHAT_RENDER_BATCH_SIZE) => {
            if (hiddenChatMessageCount.value <= 0 || isLoadingEarlierChatMessages) return;
            isLoadingEarlierChatMessages = true;
            const anchor = getChatScrollAnchor();
            const container = chatContainer.value;
            const scrollSnapshot = container ? {
                scrollTop: container.scrollTop,
                scrollHeight: container.scrollHeight
            } : null;
            const previousStartIndex = hiddenChatMessageCount.value;
            const nextRenderLimit = Math.min(
                chatHistory.value.length,
                chatRenderLimit.value + batchSize
            );
            const nextStartIndex = Math.max(0, chatHistory.value.length - nextRenderLimit);

            for (let i = nextStartIndex; i < previousStartIndex; i++) {
                const message = chatHistory.value[i];
                if (!message || !['user', 'assistant'].includes(message.role)) continue;
                message.skipReveal = true;
                message.shouldAnimate = false;
            }

            chatRenderLimit.value = nextRenderLimit;

            await restoreChatScrollAnchor(anchor, scrollSnapshot);
            isLoadingEarlierChatMessages = false;
        };

        const handleChatScroll = () => {
            const container = chatContainer.value;
            if (!container) return;

            if (isMobileComposerViewport() && currentView.value === 'chat') {
                const scrollTop = container.scrollTop;
                const distanceFromBottom = container.scrollHeight - container.clientHeight - scrollTop;
                const delta = scrollTop - lastChatScrollTop;
                const isProgrammaticScroll = expectedProgrammaticScrollTop !== null
                    && scrollTop === expectedProgrammaticScrollTop;
                expectedProgrammaticScrollTop = null;
                lastChatScrollTop = scrollTop;

                if (!isProgrammaticScroll) {
                    if (distanceFromBottom <= 40) {
                        if (!suppressMobileAutoExpandAtBottom) {
                            isMobileComposerCollapsed.value = false;
                        } else if (hasLeftBottomAfterOutsideCollapse) {
                            suppressMobileAutoExpandAtBottom = false;
                            hasLeftBottomAfterOutsideCollapse = false;
                            isMobileComposerCollapsed.value = false;
                        }
                    } else {
                        if (distanceFromBottom > 40) hasLeftBottomAfterOutsideCollapse = true;
                        if (delta < 0 && distanceFromBottom > 80) {
                            collapseMobileComposer();
                        }
                    }
                }
            }

            if (hiddenChatMessageCount.value <= 0) return;
            if (container.scrollTop > 160) {
                isChatTopUnlockArmed = true;
                return;
            }
            if (isChatTopUnlockArmed && container.scrollTop <= 80) {
                isChatTopUnlockArmed = false;
                loadEarlierChatMessages();
            }
        };

        // Reset limit when search query changes
        watch(characterSearchQuery, () => {
            characterDisplayLimit.value = 8;
        });

        const chatRoundStats = computed(() => getChatStats(chatHistory.value));
        const previousBodyLength = computed(() => getConversationBodyLength(chatHistory.value.slice(0, -1)));
        const conversationBodyLength = computed(() => previousBodyLength.value
            + getConversationBodyLength(chatHistory.value.slice(-1)));
        const currentStorySession = computed(() => (
            storySessions.value.find(session => session.id === activeStorySessionId.value) || null
        ));
        const selectedStorySession = computed(() => (
            storySessions.value.find(session => session.id === selectedStorySessionId.value) || null
        ));
        const selectedStorySessionCanDelete = computed(() => (
            Boolean(selectedStorySession.value && selectedStorySession.value.id !== STORY_SESSION_MAIN_ID)
        ));
        const currentStoryBranch = computed(() => (
            storyBranches.value.find(branch => branch.id === activeStoryBranchId.value) || null
        ));
        const storyRouteMap = computed(() => createStoryRouteMap({
            branches: storyBranches.value,
            activeBranchId: activeStoryBranchId.value,
            selectedBranchId: selectedStoryBranchId.value,
            activeWordCount: conversationBodyLength.value,
            activeFloorCount: chatRoundStats.value.floors
        }));
        const selectedStoryRouteNode = computed(() => (
            storyRouteMap.value.nodes.find(node => node.id === selectedStoryBranchId.value)
            || null
        ));
        const selectedStoryRouteCanDelete = computed(() => (
            Boolean(selectedStoryRouteNode.value && selectedStoryRouteNode.value.id !== STORY_BRANCH_MAIN_ID)
        ));
        const startStoryRouteDrag = (event) => {
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            const container = event.currentTarget;
            storyRouteDragState = {
                container,
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                scrollLeft: container.scrollLeft,
                scrollTop: container.scrollTop,
                moved: false
            };
            if (!event.target?.closest?.('.story-route-node')) {
                container.setPointerCapture?.(event.pointerId);
            }
        };
        const moveStoryRouteDrag = (event) => {
            const state = storyRouteDragState;
            if (!state || state.pointerId !== event.pointerId) return;
            const container = state.container;
            const deltaX = event.clientX - state.startX;
            const deltaY = event.clientY - state.startY;
            if (!state.moved) {
                if (Math.hypot(deltaX, deltaY) < 4) return;
                state.moved = true;
                storyRouteMapDragging.value = true;
                container.setPointerCapture?.(event.pointerId);
            }
            container.scrollLeft = state.scrollLeft - deltaX;
            container.scrollTop = state.scrollTop - deltaY;
            event.preventDefault();
        };
        const endStoryRouteDrag = (event) => {
            const state = storyRouteDragState;
            if (!state || state.pointerId !== event.pointerId) return;
            storyRouteDragState = null;
            storyRouteMapDragging.value = false;
            if (state.container.hasPointerCapture?.(event.pointerId)) {
                state.container.releasePointerCapture(event.pointerId);
            }
            if (state.moved) {
                suppressStoryRouteNodeClick = true;
                setTimeout(() => { suppressStoryRouteNodeClick = false; }, 0);
            }
        };
        const handleStoryRouteNodeClick = (branchId) => {
            if (suppressStoryRouteNodeClick) return;
            selectStoryBranchNode(branchId);
        };

        const isSecondaryClassicMemory = (memory) => memory?.secondaryCompressed === true;
        const getClassicMemoryTurnRange = (memory) => {
            const fallbackTurn = Math.max(1, Number(memory?.turn) || 1);
            const start = Math.max(1, Number(memory?.turnStart) || fallbackTurn);
            const end = Math.max(start, Number(memory?.turnEnd) || fallbackTurn);
            return { start, end };
        };
        const getClassicSecondaryMemoryMarker = (memory) => {
            const range = getClassicMemoryTurnRange(memory);
            return `总结记忆 第 ${range.start}-${range.end} 轮`;
        };

        // 按消息 ID 优先匹配，旧数据按轮次回退。统计和实际发送共用同一份分组规则。
        const groupContextMemories = (turns, candidateCount) => {
            const singleById = new Map(), singleByTurn = new Map();
            const groupById = new Map(), groupByTurn = new Map();
            for (const memory of classicMemories.value) {
                if (memory.enabled === false) continue;
                const grouped = isSecondaryClassicMemory(memory);
                const byId = grouped ? groupById : singleById;
                for (const id of memory.sourceAssistantIds || []) byId.set(id, memory);
                if (!grouped) {
                    if (!singleByTurn.has(memory.turn)) singleByTurn.set(memory.turn, memory);
                } else if (memory.sourceMemories?.length) {
                    for (const source of memory.sourceMemories) {
                        const turn = Number(source.turn);
                        if (!groupByTurn.has(turn)) groupByTurn.set(turn, memory);
                    }
                } else {
                    const { start, end } = getClassicMemoryTurnRange(memory);
                    for (let turn = Math.ceil(start); turn <= Math.min(end, turns.length); turn++) {
                        if (!groupByTurn.has(turn)) groupByTurn.set(turn, memory);
                    }
                }
            }

            const groups = new Map(), singles = [];
            for (const turn of turns) {
                if (turn.messageIndexes[1] >= candidateCount) break;
                let group, single;
                for (const index of turn.assistant._sourceIndexes) {
                    const id = chatHistory.value[index]?.id;
                    if (!id) continue;
                    group = groupById.get(id);
                    if (group) break;
                    single ??= singleById.get(id);
                }
                group ??= groupByTurn.get(turn.turn);
                if (group) {
                    if (!groups.has(group.id)) groups.set(group.id, { memory: group, turns: [] });
                    groups.get(group.id).turns.push(turn);
                } else {
                    single ??= singleByTurn.get(turn.turn);
                    if (single?.summary) singles.push({ memory: single, turn });
                }
            }
            return { groups, singles };
        };

        const summaryCompressedBodyLength = computed(() => {
            let predictedLength = conversationBodyLength.value;
            if (!memorySettings.enabled
                || classicMemories.value.length === 0) return predictedLength;

            const candidateCount = chatRoundStats.value.floors - memorySettings.summaryKeepFloors;
            if (candidateCount <= 0) return predictedLength;
            const { groups, singles } = groupContextMemories(buildConversationTurnSnapshot().turns, candidateCount);
            const getRoleLength = (turnInfo, role) => {
                const sourceMessages = (turnInfo[role]?._sourceIndexes || [])
                    .map(index => chatHistory.value[index])
                    .filter(message => message?.role === role);
                const originalMessages = sourceMessages.length > 0 ? sourceMessages : [turnInfo[role]];
                return originalMessages.reduce(
                    (total, message) => total + parseMessage(message).main.length,
                    0
                );
            };
            groups.forEach(({ memory, turns }) => {
                const originalLength = turns.reduce(
                    (total, turnInfo) => total + getRoleLength(turnInfo, 'user') + getRoleLength(turnInfo, 'assistant'),
                    0
                );
                predictedLength += getClassicSecondaryMemoryMarker(memory).length
                    + parseCot(memory.summary || '').main.length
                    - originalLength;
            });
            singles.forEach(({ memory, turn: turnInfo }) => {
                const originalLength = getRoleLength(turnInfo, 'assistant');
                predictedLength += parseCot(memory.summary).main.length - originalLength;
            });
            return Math.max(0, predictedLength);
        });
        const summaryCompressionRate = computed(() => {
            const floorCount = chatRoundStats.value.floors;
            if (floorCount <= memorySettings.summaryKeepFloors) return null;
            return conversationBodyLength.value > 0
                ? Math.max(0, Math.round((1 - summaryCompressedBodyLength.value / conversationBodyLength.value) * 100))
                : 0;
        });

        // Chat, summary and analysis models must write text, so embedding models are left out of their lists, and one
        // already saved as the summary or analysis model (picked earlier, or brought in with old settings) is cleared.
        const isEmbeddingModelId = id => /embedding/i.test(String(id || ''));
        const modelLabel = (providerId, model) => {
            const provider = modelProviders.find(item => item.id === providerId);
            return model ? `${provider?.name || '服务商不可用'} · ${model}` : '';
        };
        const routedField = target => {
            const route = modelRoutes[target];
            const providerId = modelProviderId(target);
            const canFollow = target !== 'model';
            const following = canFollow && !settings[target];
            return {
                label: route.label, providerId, model: settings[target], canFollow, following,
                effort: route.effort,
                value: following ? '跟随聊天主模型' : modelLabel(providerId, settings[target])
            };
        };
        const modelFields = computed(() => ({
            model: routedField('model'),
            assistModel: routedField('assistModel'),
            memoryClassicModel: { label: '记忆总结模型', value: memorySettings.classicModel },
            memoryEmbeddingModel: { label: '记忆向量模型', value: memorySettings.embeddingModel },
            uiTemplateModel: { label: '变量分析模型', value: settings.uiTemplateModel }
        }));
        const selectorField = computed(() => modelSelectionTarget.value === 'workshopModel'
            ? { ...workshopModel.value, label: '角色工坊模型', canFollow: true, following: !workshopSelection.value }
            : modelFields.value[modelSelectionTarget.value]);
        const selectorModel = computed(() => {
            const field = selectorField.value;
            if (!field.providerId) return field.value;
            return !field.following && selectorProviderId.value === field.providerId ? field.model : '';
        });
        const providerChoices = computed(() => modelProviders.map(({ id, name }) => {
            const { apiUrl, apiKey } = providerConnection(id);
            return { id, name, ready: !!apiUrl?.trim() && (isCustomApiProviderId(id) || !!apiKey?.trim()) };
        }));
        const selectorCatalog = computed(() => modelCatalogs.get(selectorProviderId.value));
        const selectableModels = computed(() => {
            const models = selectorCatalog.value?.models || [];
            return modelSelectionTarget.value === 'memoryEmbeddingModel'
                ? models : models.filter(model => !isEmbeddingModelId(model.id));
        });
        watch(() => [memorySettings.classicModel, settings.uiTemplateModel], ([classicModel, analysisModel]) => {
            if (isEmbeddingModelId(classicModel)) memorySettings.classicModel = '';
            if (isEmbeddingModelId(analysisModel)) settings.uiTemplateModel = '';
        }, { immediate: true });

        const modelTags = computed(() => {
            const counts = { all: selectableModels.value.length, other: 0 };
            const tags = new Set();

            selectableModels.value.forEach(m => {
                const id = m.id.toLowerCase();
                let found = false;
                for (const family of popularModelFamilies) {
                    if (id.includes(family)) {
                        tags.add(family);
                        counts[family] = (counts[family] || 0) + 1;
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    counts.other++;
                }
            });
            const result = [{ name: 'all', count: counts.all }];
            Array.from(tags).sort().forEach(t => result.push({ name: t, count: counts[t] }));
            if (counts.other > 0) result.push({ name: 'other', count: counts.other });
            return result;
        });

        const filteredModels = computed(() => {
            let result = selectableModels.value;

            if (activeModelTag.value && activeModelTag.value !== 'all') {
                if (activeModelTag.value === 'other') {
                    result = result.filter(m => {
                        const id = m.id.toLowerCase();
                        return !popularModelFamilies.some(family => id.includes(family));
                    });
                } else {
                    result = result.filter(m => m.id.toLowerCase().includes(activeModelTag.value));
                }
            }

            const searchQuery = modelSelectionTarget.value === 'memoryEmbeddingModel' ? 'embedding' : modelSearchQuery.value;
            if (searchQuery) {
                const query = searchQuery.toLowerCase();
                result = result.filter(m => m.id.toLowerCase().includes(query));
            }

            return [...result].sort((a, b) => a.id.localeCompare(b.id));
        });

        const getCharacterWICount = (char) => {
            if (!char.worldInfo) return 0;
            return char.worldInfo.reduce((count, entry) => (
                count + (systemWorldInfoNames.includes(entry.comment) ? 0 : 1)
            ), 0);
        };

        const getCharacterRegexCount = (char) => {
            if (!char.regexScripts) return 0;
            return char.regexScripts.reduce((count, script) => (
                count + (systemRegexNames.includes(script.name || script.scriptName) ? 0 : 1)
            ), 0);
        };

        // --- Methods ---

        // Toast Notification
        const showToast = (message, type = 'info', duration = 2000) => {
            const id = `${Date.now()}-${toastIdSeed++}`;
            toasts.value.push({ id, message, type, icon: getToastIcon(message, type) });
            setTimeout(() => {
                toasts.value = toasts.value.filter(t => t.id !== id);
            }, duration);
        };

        const yieldToUi = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
        // 超长对话分批处理，给滚动、绘制和停止操作留出时间。
        const forEachHistoryMessage = async (messages, signal, visit) => {
            let deadline = performance.now() + 8;
            for (let i = 0; i < messages.length; i++) {
                if (performance.now() >= deadline) {
                    await (window.scheduler?.postTask(() => {}) ?? new Promise(resolve => setTimeout(resolve, 0)));
                    if (signal?.aborted) throw createAbortReason();
                    deadline = performance.now() + 8;
                }
                if (visit(messages[i], i) === false) break;
            }
        };

        // Confirmation Dialog
        const confirmAction = (message, callback) => {
            confirmMessage.value = message;
            confirmCallback.value = callback;
            showConfirmModal.value = true;
        };

        const runConfirmCallback = async (callback) => {
            try {
                await yieldToUi();
                await callback();
            } catch (error) {
                console.error('Confirm action failed:', error);
                showToast(error?.message || '操作失败', 'error');
            }
        };

        const handleConfirm = () => {
            const callback = confirmCallback.value;
            showConfirmModal.value = false;
            confirmCallback.value = null;
            document.activeElement?.blur?.();
            if (callback) runConfirmCallback(callback);
        };

        const handleCancel = () => {
            showConfirmModal.value = false;
            confirmCallback.value = null;
            document.activeElement?.blur?.();
        };

        // Regex Processing
        // 辅助函数：当自动生图关闭时，只从发送给模型的上下文里移除可生图替换的内容
        const stripDisabledImageGenContext = (text) => {
            if (!text) return text;
            if (isAutoImageGenEnabled.value) return text; // 生图开启时保留
            return String(text)
                .replace(/<image\b[^>]*>[\s\S]*?<\/image>/gi, '')
                .replace(getImageTagRegex(), '')
                .replace(/[ \t]+\n/g, '\n')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
        };
        // 先确认能匹配再替换：全局替换不论命中与否都会先解析整段替换文本，
        // 卡里几百 KB 的界面模板会在每条消息的每个片段上被重复解析。
        const replaceMatched = (text, re, replacement) => {
            re.lastIndex = 0;
            const matched = re.test(text);
            re.lastIndex = 0;
            return matched ? text.replace(re, replacement) : text;
        };
        const isImageScript = script => (script.name || script.scriptName) === 'NAI画图正则';
        const orderedScripts = computed(() => [...regexScripts.value].sort((a, b) => isImageScript(a) - isImageScript(b)));
        const processRegex = (text, options = {}) => {
            if (!text) return '';
            // options: { isDisplay, isPrompt, role, depth }
            const { isDisplay = false, isPrompt = false, role = null, depth = 0 } = options;
            let result = replaceUserNamePlaceholder(text);
            if (role === 'system') return result;
            orderedScripts.value.forEach(script => {
                // 明确检查 enabled 字段：只有显式设置为 false 才跳过
                if (script.enabled === false) return;

                // Placement Check (1=User, 2=AI)
                // 如果 placement 未定义，默认为全部生效 (兼容旧数据)
                const placement = script.placement || [1, 2];
                if (role === 'user' && !placement.includes(1)) return;
                if (role === 'assistant' && !placement.includes(2)) return;

                // Mode Check
                const userOnly = script.markdownOnly || !script.promptOnly;
                if (isDisplay && script.promptOnly) return; // 显示模式下，跳过仅AI可见的正则
                if (isPrompt && userOnly) return; // 发送给AI前，跳过仅用户可见的正则；两项都没勾也按仅用户可见处理

                // Depth Check
                if (script.minDepth !== null && script.minDepth !== undefined && depth < script.minDepth) return;
                if (script.maxDepth !== null && script.maxDepth !== undefined && depth > script.maxDepth) return;

                try {
                    // 兼容外部正则字段：findRegex/regex, replaceString/replacement
                    let regexPattern = script.regex || script.findRegex;
                    let flags = script.flags || script.regexFlags || 'g';
                    const replacement = script.hasOwnProperty('replacement')
                        ? script.replacement
                        : (script.replaceString || '');

                    if (!regexPattern) return;
                    if (isImageScript(script)) {
                        if (!/image###/i.test(result)) return;
                        const renderImage = (_, tag) => replacement.replace('$1', () => escapeXmlAttribute(tag));
                        result = cardUtils.transformUnprotectedText(result, part => part.replace(getImageTagRegex(), renderImage));
                        return;
                    }

                    // 解析 /pattern/flags 格式
                    if (regexPattern.startsWith('/') && regexPattern.lastIndexOf('/') > 0) {
                        const lastSlash = regexPattern.lastIndexOf('/');
                        const potentialFlags = regexPattern.substring(lastSlash + 1);
                        // 简单的 flags 验证
                        if (/^[gimsuy]*$/.test(potentialFlags)) {
                            flags = potentialFlags;
                            regexPattern = regexPattern.substring(1, lastSlash);
                        }
                    }

                    ({ pattern: regexPattern, flags } = cardUtils.normalizeRegexModifiers(regexPattern, flags));
                    const re = new RegExp(regexPattern, flags);

                    // 普通正则保护 HTML/代码；明确匹配标签或代码围栏的规则仍直接执行。
                    if (!/[<>]/.test(regexPattern) && !regexPattern.includes('```')) {
                        const wholeMatch = re.exec(result);
                        re.lastIndex = 0;
                        const wrapped = wholeMatch?.[0] === result ? result.replace(re, replacement) : null;
                        re.lastIndex = 0;
                        // 完整保留原文的整条包裹只执行一次，避免给面板内每段文字重复套壳。
                        result = wrapped !== null && wrapped.includes(result)
                            ? wrapped
                            : cardUtils.transformUnprotectedText(result, part => replaceMatched(part, re, replacement));
                    } else {
                        result = replaceMatched(result, re, replacement);
                    }

                } catch (e) {
                    console.error(`Regex error in script "${script.name || 'Unnamed'}":`, e.message);
                }
            });
            return role === 'assistant' ? getStyleFilteredContent(result, options.message) : result;
        };
        // 记忆编号对应的轮次（单轮 3，合并总结 1-5），正文角标和判断依据弹窗都显示轮次。
        const memoryCitationLabels = computed(() => new Map(flattenClassicMemories(classicMemories.value)
            .filter(memory => Number.isInteger(memory.no))
            .map(memory => {
                const range = getClassicMemoryTurnRange(memory);
                return [memory.no, range.start === range.end ? String(range.start) : `${range.start}-${range.end}`];
            })));
        const memoryCitationVersion = computed(() => [...memoryCitationLabels.value].map(entry => entry.join(':')).join(','));
        const {
            clearCaches: clearMessageRenderCaches,
            contentUsesHtmlFrame,
            decorateMemoryCitations,
            renderHelperMarkdown,
            renderMarkdown: renderMessageMarkdown
        } = createMessageRenderer({
            processRegex,
            cardUtils, imageCardTemplate, filterBlockedStyleText,
            replaceUserPlaceholder: replaceUserNamePlaceholder,
            createExecutableHtmlIframe,
            marked,
            DOMPurify,
            getMemoryCitationLabel: no => memoryCitationLabels.value.get(no),
            getMemoryCitationVersion: () => memoryCitationVersion.value
        });
        watch(() => [settings.styleFilterEnabled, regexScripts.value, user.name], () => {
            clearMessageRenderCaches();
        }, { deep: true });

        const renderMarkdown = (text, role = 'assistant', skipRegex = false, allowHtml = true, message = null) => {
            if (!helperTextMode.value || !allowHtml) return renderMessageMarkdown(text, role, skipRegex, allowHtml);
            if (role !== 'assistant') return renderMessageMarkdown(text, role, true, false);
            const covered = tavern.coveredRanges(text, message);
            const images = [];
            if (DOMPurify.isSupported && !skipRegex && message && /image###/i.test(text)) {
                const enabled = isAutoImageGenEnabled.value && regexScripts.value.find(isImageScript)?.enabled;
                for (const [index, match] of helperImageMatches(text).entries()) {
                    if (covered.some(({ start, end }) => match.index < end && match.index + match[0].length > start)) continue;
                    const tag = replaceUserNamePlaceholder(match[1]);
                    if (enabled || message.generatedImages?.[index]?.tag === tag) images.push({ index, match, tag });
                }
            }
            const html = renderHelperMarkdown(text, images, covered, skipRegex);
            if (html || covered.length) return html;
            const emptyText = tavern.ui.active ? '酒馆助手 · 交互界面' : undefined;
            return cardUtils.renderHelperFallback('', emptyText);
        };

        const messageUsesHtmlFrame = (msg) => {
            if (!msg || !msg.content || helperTextMode.value) return false;
            if (msg.isTriggered) return msg.showRaw && contentUsesHtmlFrame(msg.content, msg.role);
            const parsed = parseMessage(msg);
            return contentUsesHtmlFrame(parsed.main || msg.content, msg.role);
        };

        const messageHasUiTemplateBlocks = (msg) => {
            const blocks = msg?.uiTemplateBlocks;
            if (!blocks) return false;
            return (Array.isArray(blocks.top) && blocks.top.length > 0)
                || (Array.isArray(blocks.bottom) && blocks.bottom.length > 0);
        };

        const messageHasPendingUiTemplate = (msg) => (
            !!msg
            && uiTemplateUpdateStatus.state === 'running'
            && uiTemplateUpdateStatus.targetMessageId === msg.id
            && activeUiTemplates.value.length > 0
        );

        const messageUsesWideLayout = (msg) => {
            if (!msg) return false;
            return !!(
                msg.reasoning
                || parseMessage(msg).cot
                || (Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0)
                || (helperTextMode.value && msg.role === 'assistant' && /image###/i.test(msg.content)
                    && (msg.generatedImages?.length || isAutoImageGenEnabled.value))
                || messageUsesHtmlFrame(msg)
                || messageHasUiTemplateBlocks(msg)
                || messageHasPendingUiTemplate(msg)
            );
        };

        const collapseNativeReasoning = (message) => {
            if (message && message.role === 'assistant' && typeof message.reasoning === 'string' && message.reasoning.trim()) {
                if (message.isReasoningUserToggled || message.isReasoningAutoCollapsed) return;
                message.isReasoningOpen = false;
                message.isReasoningAutoCollapsed = true;
            }
        };

        const appendAssistantResponseError = (message, errorMessage) => {
            message.responseError = [
                message.responseError,
                String(errorMessage || '生成失败')
            ].filter(Boolean).join('\n\n');
            message.shouldAnimate = false;
            collapseNativeReasoning(message);
        };

        const collapseActiveNativeReasoning = () => {
            collapseNativeReasoning(chatHistory.value[chatHistory.value.length - 1]);
        };

        // API & Models
        // Each request owns its own entry. A late response cannot replace another provider's list.
        watch(() => modelProviders.map(({ id }) => providerConnection(id)), (connections, previous) => {
            connections.forEach(({ apiUrl, apiKey }, index) => {
                if (apiUrl !== previous[index].apiUrl || apiKey !== previous[index].apiKey) {
                    modelCatalogs.delete(modelProviders[index].id);
                }
            });
        });
        const fetchModels = async (isManual = false, providerId = settings.apiProviderId) => {
            const provider = providerChoices.value.find(item => item.id === providerId);
            const cached = modelCatalogs.get(providerId);
            if (cached?.loading || (!isManual && cached && !cached.error)) return;
            const entry = reactive({ loading: false, models: [], error: '' });
            modelCatalogs.set(providerId, entry);
            if (!provider?.ready) {
                entry.error = `请先在设置中配置${provider?.name || '该服务商'}的连接`;
                if (isManual) showToast(entry.error, 'info');
                return;
            }
            const { apiUrl, apiKey } = providerConnection(providerId);
            entry.loading = true;
            try {
                const data = await requestJson({ url: buildApiEndpoint(apiUrl, 'models'), apiKey: apiKey.trim() });
                if (!Array.isArray(data?.data)) throw new Error('模型列表格式不正确');
                const ids = data.data.map(model => model?.id).filter(id => typeof id === 'string' && id.trim());
                entry.models = [...new Set(ids)].map(id => ({ id }));
                if (isManual && modelCatalogs.get(providerId) === entry && !showModelSelector.value) {
                    showToast(`已获取 ${provider.name} 的 ${entry.models.length} 个模型`, 'success');
                }
            } catch (error) {
                entry.error = '获取模型失败: ' + error.message;
                if (isManual && modelCatalogs.get(providerId) === entry && !showModelSelector.value) {
                    showToast(entry.error, 'error');
                }
            } finally {
                entry.loading = false;
            }
        };

        const browseProvider = providerId => {
            selectorProviderId.value = providerId;
            modelSearchQuery.value = modelSelectionTarget.value === 'memoryEmbeddingModel' ? 'embedding' : '';
            activeModelTag.value = 'all';
            void fetchModels(false, providerId);
        };
        const openModelSelector = (target) => {
            modelSelectionTarget.value = target;
            showChatModelSelector.value = false;
            const providerId = selectorField.value.providerId;
            browseProvider(modelProviders.some(item => item.id === providerId) ? providerId : settings.apiProviderId);
            showModelSelector.value = true;
        };

        const selectModel = (modelId) => {
            const target = modelSelectionTarget.value;
            const route = modelRoutes[target];
            if (route) {
                if (!modelId && target === 'model') return;
                settings[route.provider] = modelId ? selectorProviderId.value : '';
                settings[target] = modelId;
            } else if (target === 'workshopModel') {
                workshopSelection.value = modelId ? { model: modelId, providerId: selectorProviderId.value } : null;
            } else if (target === 'memoryEmbeddingModel') {
                memorySettings.embeddingModel = modelId;
            } else if (target === 'memoryClassicModel') {
                memorySettings.classicModel = modelId;
            } else if (target === 'uiTemplateModel') {
                settings.uiTemplateModel = modelId;
            }
            showModelSelector.value = false;
        };

        const checkConnectionStatus = async (status, latency, label, request) => {
            status.value = 'checking';
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10000);
            const startTime = performance.now();
            try {
                await request(controller.signal);
                status.value = 'connected';
                latency.value = Math.round(performance.now() - startTime);
            } catch (error) {
                console.warn(`${label} Status Check Failed:`, error);
                status.value = 'error';
            } finally {
                clearTimeout(timeoutId);
            }
        };

        const checkApiStatus = async () => {
            if (!providerChoices.value.find(provider => provider.id === settings.apiProviderId)?.ready) {
                apiStatus.value = 'error';
                return;
            }
            await checkConnectionStatus(apiStatus, apiLatency, 'API', signal => (
                requestJson({ url: buildApiEndpoint(settings.apiUrl, 'models'), apiKey: settings.apiKey, signal })
            ));
        };

        const checkImageGenStatus = async () => {
            if (colabDefault.value) return;
            activeProbeAbortController?.abort();
            const controller = new AbortController();
            activeProbeAbortController = controller;
            const requestId = ++imageProbeSeq;
            const epoch = providerEpoch;
            const providerId = settings.imageProviderId || 'sta1n-nai';
            const isCurrent = () => requestId === imageProbeSeq && epoch === providerEpoch
                && !controller.signal.aborted && settings.imageProviderId === providerId;
            imageGenStatus.value = 'checking';
            const startTime = performance.now();
            try {
                const result = await imageGenerationService.probe(providerId, {
                    snapshot: buildImageSnapshot(providerId),
                    signal: controller.signal
                });
                if (!isCurrent()) return;
                if (result && result.ok === false) throw new Error(result.message || result.error || '连接失败');
                imageGenStatus.value = (result && result.authVerified === false) ? 'reachable' : 'connected';
                imageGenLatency.value = Math.round(performance.now() - startTime);
            } catch (error) {
                if (isCurrent()) imageGenStatus.value = 'error';
            }
        };

        const checkAllStatuses = () => {
            checkApiStatus();
            checkImageGenStatus();
            fetchQuota();
        };

        const createAbortReason = (message = 'Operation aborted') => new DOMException(message, 'AbortError');
        const abortSafely = (controller, message) => {
            if (!controller || controller.signal.aborted) return;
            controller.abort(createAbortReason(message));
        };

        // Chat Logic
        const markActiveToolInlineWorkCancelled = () => {
            let changed = false;
            chatHistory.value.forEach(msg => {
                if (!msg || msg.role !== 'assistant' || !Array.isArray(msg.toolCalls)) return;
                msg.toolCalls.forEach(toolCall => {
                    if (!toolCall || !['receiving', 'queued', 'running', 'continuing'].includes(toolCall.status)) return;
                    toolCall.status = 'error';
                    toolCall.error = '生成已中止';
                    toolCall.resultText = toolCall.resultText || toolCall.error;
                    changed = true;
                });
            });
            if (changed) {
                activeToolContinuationMessageId.value = null;
                activeToolContinuationToolCallId.value = null;
                activeToolContinuationHasResponse.value = false;
                activeToolHandoffPending.value = false;
                activeToolContinuationPending.value = false;
                saveChatHistoryNow();
            }
        };

        const stopGeneration = () => {
            abortUiTemplateUpdate();
            abortSafely(abortController.value, 'Generation cancelled by user');
            abortSafely(activeToolQueueAbortController, 'Generation cancelled by user');
            if (hasActiveToolInlineWork.value) {
                markActiveToolInlineWorkCancelled();
            }
        };

        const waitForConversationIdle = async (timeoutMs = 3000) => {
            const startedAt = Date.now();
            while (isConversationBusy.value && Date.now() - startedAt < timeoutMs) {
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            return !isConversationBusy.value;
        };

        const MAX_CHAT_IMAGES = 3;
        const getMessageImages = (message) => {
            if (message?.role !== 'user') return [];
            const sources = Array.isArray(message._sourceIndexes)
                ? message._sourceIndexes.map(index => chatHistory.value[index])
                : [message];
            return sources.flatMap(source => source?.imageAttachments || []);
        };
        const appendMessageImageDescriptions = (message, content) => {
            const descriptions = getMessageImages(message).map((image, index) =>
                `图片 ${index + 1}：${image.description?.trim() || '用户上传的图片'}`
            );
            return [String(content || '').trim(), ...descriptions].filter(Boolean).join('\n\n');
        };
        const buildChatMessageContent = (message, content) => {
            const images = getMessageImages(message).filter(image => image.dataUrl);
            if (!images.length) return content;
            return [
                ...(content ? [{ type: 'text', text: content }] : []),
                ...images.map(image => ({ type: 'image_url', image_url: { url: image.dataUrl, detail: 'high' } }))
            ];
        };
        const clearPendingChatImages = () => {
            chatImageSelectionEpoch++;
            pendingChatImages.value = [];
        };
        const clearPendingCardInteraction = () => {
            pendingCardInteraction.value = '';
        };
        const removePendingChatImage = (id) => {
            pendingChatImages.value = pendingChatImages.value.filter(image => image.id !== id);
        };
        const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('图片读取失败'));
            reader.readAsDataURL(file);
        });
        const requestChatImageSelection = (input) => {
            if (pendingChatImages.value.length + pendingChatImageReadCount.value >= MAX_CHAT_IMAGES) {
                showToast(`单次最多上传 ${MAX_CHAT_IMAGES} 张图片`, 'warning');
                return;
            }
            input?.click();
        };
        const handleChatImageSelection = async (event) => {
            const input = event.target;
            const availableSlots = MAX_CHAT_IMAGES - pendingChatImages.value.length - pendingChatImageReadCount.value;
            const selectedFiles = Array.from(input.files || []);
            input.value = '';
            if (selectedFiles.length === 0 || availableSlots <= 0) return;

            const imageFiles = selectedFiles.filter(file => file.type.startsWith('image/') && file.size <= 20 * 1024 * 1024);
            const files = imageFiles.slice(0, availableSlots);
            if (files.length < selectedFiles.length) {
                showToast(`单次最多发送 ${MAX_CHAT_IMAGES} 张图片，且每张不能超过 20 MB`, 'warning');
            }
            if (files.length === 0) return;

            const selectionEpoch = chatImageSelectionEpoch;
            pendingChatImageReadCount.value += files.length;
            try {
                const images = await Promise.all(files.map(async file => ({
                    id: generateUUID(),
                    name: file.name,
                    dataUrl: await compressImage(await readFileAsDataUrl(file), 1600, 0.86)
                })));
                if (selectionEpoch !== chatImageSelectionEpoch) return;
                pendingChatImages.value.push(...images);
            } catch (error) {
                console.error('Image selection failed:', error);
                showToast(error.message || '图片读取失败', 'error');
            } finally {
                pendingChatImageReadCount.value -= files.length;
            }
        };

        const sendMessage = async () => {
            if (switchingConversation.value) return;
            if ((!userInput.value.trim() && pendingChatImages.value.length === 0 && !pendingCardInteraction.value) || isConversationBusy.value || pendingChatImageReadCount.value > 0) return;

            const content = userInput.value.trim();
            tavern.confirmDraft(content);
            const cardInteraction = pendingCardInteraction.value;
            const imageAttachments = pendingChatImages.value.map(({ dataUrl }) => ({ dataUrl }));
            const startTime = Date.now(); // Record click time
            userInput.value = '';
            clearPendingCardInteraction();
            clearPendingChatImages();

            if (cardInteraction) {
                chatHistory.value.push({
                    id: generateUUID(),
                    role: 'user',
                    content: cardInteraction,
                    isSelf: true,
                    isTriggered: true,
                    shouldAnimate: true,
                    skipReveal: true
                });
            }
            if (content || imageAttachments.length) await submitChatTurn(content, imageAttachments, startTime);
            else if (cardInteraction) {
                await nextTick();
                await generateResponse(startTime);
            } else await submitChatTurn('', [], startTime);
        };

        const submitChatTurn = async (content, imageAttachments, startTime, ankoRecord) => {
            if (content || imageAttachments.length) {
                const previousMessage = chatHistory.value[chatHistory.value.length - 1];
                if (ankoRecord && previousMessage?.role === 'user') previousMessage._preventContextMerge = true;
                // Add user message locally with NAME
                chatHistory.value.push({
                    id: generateUUID(),
                    role: 'user',
                    name: user.name,
                    content,
                    shouldAnimate: true,
                    skipReveal: true,
                    isSelf: true,
                    avatar: user.avatar,
                    imageAttachments,
                    ...(ankoRecord ? { anko: ankoRecord, _preventContextMerge: true } : {})
                });
            }
            await nextTick();

            await generateResponse(startTime);
        };

        const anko = window.useAnko({
            busy: isConversationBusy,
            scope: () => JSON.stringify([currentView.value, currentCharacter.value?.uuid,
                activeStorySessionId.value, activeStoryBranchId.value, isConversationBusy.value, settings.showAnkoButton]),
            scopeHistory: () => JSON.stringify([currentCharacter.value?.uuid,
                activeStorySessionId.value, activeStoryBranchId.value,
                chatHistory.value.map(m => [m.id, m.content])]),
            submit: (content, record) => submitChatTurn(content, [], Date.now(), record),
            requestTable: async (question, signal) => {
                const recent = postprocessChatHistory(chatHistory.value.slice(-12))
                    .map(m => `${m.name || m.role}：${parseCot(m.content).main}`).join('\n').slice(-12000);
                const result = await requestTrackedChatCompletion({
                    ...resolveModel('assistModel'), temperature: settings.temperature, stream: false, signal,
                    messages: [{ role: 'system', content: `你是安科骰表编辑。根据角色和最近剧情，围绕玩家问题或一个尚未揭晓的悬念出题。
给出四个彼此互斥、具体、下一段就能演绎的结果，按顺势、合理变化、意外、罕见转折排列。尊重已知事实，不替玩家决定行动或感情。
只返回 JSON：{"question":"问题","outcomes":["结果一","结果二","结果三","结果四"]}。问题和各项尽量在30字以内。不要标序号、掷骰或续写。` },
                    { role: 'user', content: `${getCurrentCharacterPrompt()}\n${buildUserInfoPrompt()}\n最近剧情：\n${recent}\n${question ? `指定问题：${question}` : '请自由出题。'}` }]
                }, 'anko');
                return parseCot(result.content).main;
            }
        });

        const replyAssist = window.useReplyAssist({
            busy: isConversationBusy,
            save: scheduleChatHistorySave,
            history: chatHistory,
            scope: () => JSON.stringify([currentCharacter.value?.uuid,
                activeStorySessionId.value, activeStoryBranchId.value]),
            requestSuggestions: async (index, signal) => {
                const previous = chatHistory.value[index].replySuggestions;
                const refresh = Array.isArray(previous) ? `\n请换一组行动，避免重复这些选项：${JSON.stringify(previous)}` : '';
                const history = postprocessChatHistory(chatHistory.value.slice(Math.max(0, index - 7), index + 1))
                    .map(item => `${item.name || item.role}：${parseCot(item.content).main}`)
                    .join('\n')
                    .slice(-8000);
                const baseRequest = {
                    ...resolveModel('assistModel'),
                    temperature: Math.min(settings.temperature, 0.8),
                    stream: false,
                    signal,
                    messages: [
                        { role: 'system', content: `根据这段角色扮演对话，为用户生成恰好 3 条下一步可发送的行动或台词。
以玩家的口吻写可直接发送的短句，延续玩家之前的视角和语言。每条不超过 100 字。三个选项应有不同的行动意图，可以是台词或动作。不要替其他角色作答、预判结果或添加列表序号。
只返回 JSON：{"suggestions":["选项一","选项二","选项三"]}。` },
                        { role: 'user', content: `${getCurrentCharacterPrompt()}\n用户设定：${buildUserInfoPrompt()}\n对话：\n${history}${refresh}` }
                    ]
                };
                let response;
                try {
                    response = await requestTrackedChatCompletion({
                        ...baseRequest,
                        responseFormat: { type: 'json_object' }
                    }, 'reply_assist');
                } catch (error) {
                    const msg = typeof error?.message === 'string' ? error.message : '';
                    const responseFormatUnsupported = error?.apiError?.param === 'response_format'
                        || /(?:['"`]?(?:response_format|json_object)['"`]?\s+(?:is\s+)?(?:not\s+supported|unsupported|unknown|unrecognized|invalid)|(?:does\s+not|doesn't|do\s+not|don't)\s+support\s+(?:the\s+)?['"`]?(?:response_format|json_object)['"`]?|(?:unsupported|unknown|unrecognized|invalid)\s+(?:(?:parameter|field|value|type)\s*)?(?::|for)?\s*['"`]?(?:response_format|json_object)['"`]?\b)/i.test(msg);
                    if (signal?.aborted || !(error?.status === 400 || error?.status === 422) || !responseFormatUnsupported) throw error;
                    response = await requestTrackedChatCompletion(baseRequest, 'reply_assist');
                }
                const rawMain = parseCot(response.content).main.trim();
                return extractSuggestionsFromText(rawMain);
            }
        });
        const latestReply = computed(() => {
            if (isConversationBusy.value) return null;
            return chatHistory.value.findLast(message =>
                message.role === 'assistant' && !message.responseError && parseCot(message.content).main.trim());
        });
        const latestTurnReply = computed(() => {
            const candidate = latestReply.value;
            if (!candidate) return null;
            const candidateIndex = chatHistory.value.indexOf(candidate);
            if (candidateIndex < 0) return null;
            const hasNewerUserTurn = chatHistory.value.slice(candidateIndex + 1).some(message => message.role === 'user');
            return hasNewerUserTurn ? null : candidate;
        });
        const requestLatestSuggestions = async () => {
            const target = latestReply.value;
            if (!target) return;
            showChatModelSelector.value = false;
            anko.draft.open = false;
            await replyAssist.generate(target);
            await nextTick();
            if (latestReply.value !== target || isConversationBusy.value) return;
            const index = chatHistory.value.indexOf(target);
            const options = chatContainer.value?.querySelector('[data-latest-reply-suggestions]') || chatContainer.value?.querySelector(`[data-chat-index="${index}"] .reply-suggestions`);
            if (!options || !inputBox.value) return;
            const rect = options.getBoundingClientRect();
            if (rect.top < 0 || rect.bottom > inputBox.value.getBoundingClientRect().top) {
                options.scrollIntoView({ block: 'center', behavior: 'auto' });
                markProgrammaticChatScroll(chatContainer.value);
            }
        };
        let suggestedDraft = null;
        watch(userInput, value => {
            if (value !== suggestedDraft?.value) suggestedDraft = null;
        });
        const useReplySuggestion = async (text) => {
            // Only replace our own last insertion; keep anything the player typed.
            const draft = suggestedDraft?.value === userInput.value ? suggestedDraft.prefix : userInput.value;
            const prefix = draft && !draft.endsWith('\n') ? `${draft}\n` : draft;
            suggestedDraft = { prefix, value: prefix + text };
            fillingFromReplySuggestion = true;
            try {
                userInput.value = suggestedDraft.value;
                await nextTick();
                if (isMobileComposerCollapsed.value && isMobileComposerViewport()) return;
                inputBox.value?.focus();
            } finally {
                fillingFromReplySuggestion = false;
            }
        };

        const scrollChatToBottom = async () => {
            await nextTick();
            const container = chatContainer.value;
            if (!container) return;
            container.scrollTop = chatHistory.value.length > 1 ? container.scrollHeight : 0;
            markProgrammaticChatScroll(container);
        };

        const clearChat = () => {
            confirmAction('确定要清空聊天记录吗？记忆也将一并清空，此操作无法撤销。', () => {
                clearPendingChatImages();
                clearPendingCardInteraction();
                abortConversationBackgroundWork();
                resetChatRenderWindow();
                cancelBookSavesFrom(0);
                chatHistory.value = createInitialChatHistory(currentCharacter.value);
                resetMobileComposerCollapseState();
                classicMemories.value = [];
                resetUiTemplateRuntimeState();
                saveData();
                showToast('聊天记录、记忆和变量记录已清空', 'success');
            });
        };

        const getNativeFullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
        const requestNativeFullscreen = (element) => {
            if (element.requestFullscreen) return element.requestFullscreen();
            if (element.webkitRequestFullscreen) return element.webkitRequestFullscreen();
        };
        const exitNativeFullscreen = () => {
            if (document.exitFullscreen) return document.exitFullscreen();
            if (document.webkitExitFullscreen) return document.webkitExitFullscreen();
            return Promise.resolve();
        };

        const getNativeSystemBars = () => {
            if (!window.Capacitor?.isNativePlatform?.()) return null;
            const systemBars = window.Capacitor?.Plugins?.SystemBars;
            if (typeof systemBars?.hide !== 'function' || typeof systemBars?.show !== 'function') return null;
            return systemBars;
        };
        const isChatFullscreenTransitioning = ref(false);
        let pendingFullscreenOps = 0;
        let isNativeSystemBarsFullscreen = false;
        let fullscreenTransition = Promise.resolve();

        const runFullscreenTransition = (task) => {
            pendingFullscreenOps += 1;
            isChatFullscreenTransitioning.value = true;
            const next = fullscreenTransition.then(task, task);
            fullscreenTransition = next.catch(() => { }).finally(() => {
                pendingFullscreenOps -= 1;
                isChatFullscreenTransitioning.value = pendingFullscreenOps > 0;
            });
            return next;
        };

        const isAnyFullscreenActive = () => isNativeSystemBarsFullscreen || !!getNativeFullscreenElement();

        const exitChatFullscreenNow = async ({ silent = false } = {}) => {
            if (isNativeSystemBarsFullscreen) {
                const systemBars = getNativeSystemBars();
                if (!systemBars) {
                    const err = new Error('SystemBars plugin unavailable');
                    if (!silent) {
                        console.error('Exit fullscreen failed:', err);
                        showToast('退出全屏失败', 'error');
                    }
                    isChatFullscreen.value = true;
                    return false;
                }
                try {
                    await systemBars.show();
                    isNativeSystemBarsFullscreen = false;
                    isChatFullscreen.value = false;
                    return true;
                } catch (err) {
                    // Keep active native state so callers do not assume bars are visible.
                    isNativeSystemBarsFullscreen = true;
                    isChatFullscreen.value = true;
                    if (!silent) {
                        console.error('Exit fullscreen failed:', err);
                        showToast('退出全屏失败', 'error');
                    }
                    return false;
                }
            }
            if (getNativeFullscreenElement()) {
                try {
                    await exitNativeFullscreen();
                } catch (err) {
                    isChatFullscreen.value = !!getNativeFullscreenElement();
                    if (!silent) {
                        console.error('Exit fullscreen failed:', err);
                        showToast('退出全屏失败', 'error');
                    }
                    return !isChatFullscreen.value;
                }
            }
            isChatFullscreen.value = !!getNativeFullscreenElement();
            return !isChatFullscreen.value;
        };

        const exitChatFullscreen = (options) => runFullscreenTransition(() => exitChatFullscreenNow(options));

        const toggleChatFullscreen = () => runFullscreenTransition(async () => {
            if (isAnyFullscreenActive()) {
                await exitChatFullscreenNow();
                return;
            }
            if (currentView.value !== 'chat') return;
            const systemBars = getNativeSystemBars();
            if (systemBars) {
                try {
                    closeNavigation();
                    await systemBars.hide();
                    isNativeSystemBarsFullscreen = true;
                    isChatFullscreen.value = true;
                } catch (err) {
                    isNativeSystemBarsFullscreen = false;
                    isChatFullscreen.value = false;
                    console.error('Toggle fullscreen failed:', err);
                    showToast('全屏失败', 'error');
                }
                return;
            }
            const fullscreenTarget = document.documentElement;
            if (!fullscreenTarget.requestFullscreen && !fullscreenTarget.webkitRequestFullscreen) {
                showToast('当前浏览器不支持全屏', 'warning');
                return;
            }
            try {
                closeNavigation();
                await requestNativeFullscreen(fullscreenTarget);
                isChatFullscreen.value = !!getNativeFullscreenElement();
            } catch (err) {
                isChatFullscreen.value = !!getNativeFullscreenElement();
                console.error('Toggle fullscreen failed:', err);
                showToast('全屏失败', 'error');
            }
        });

        const syncChatFullscreenState = () => {
            if (isNativeSystemBarsFullscreen) return;
            isChatFullscreen.value = !!getNativeFullscreenElement();
        };

        const copyMessage = (content) => {
            navigator.clipboard.writeText(stripMemoryCitations(stripUiTemplateUpdateBlock(content))).then(() => {
                showToast('已复制到剪贴板', 'success');
            }).catch(err => {
                console.error('Copy failed:', err);
                showToast('复制失败', 'error');
            });
        };

        const editMessage = (index) => {
            const msg = chatHistory.value[index];
            if (msg) {
                const messageEl = chatContainer.value?.querySelector(`[data-chat-index="${index}"] .message-content-wrapper`);
                const messageHeight = messageEl?.getBoundingClientRect?.().height || 0;
                msg.isEditing_Message = true;
                const cotInfo = parseMessage(msg);
                const uiTemplateUpdateMatch = findUiTemplateUpdateBlock(msg.content);
                msg.originalCot = cotInfo.ranges.map(({ start, end }) => msg.content.slice(start, end)).join('\n\n')
                    + cotInfo.closingTags;
                msg.originalUiTemplateUpdate = uiTemplateUpdateMatch ? uiTemplateUpdateMatch[0] : '';
                msg.originalEditMessageContent = stripUiTemplateUpdateBlock(cotInfo.main);
                msg.editMessageContent = msg.originalEditMessageContent;
                msg.editMessageHeight = Math.min(0.7 * window.innerHeight, Math.max(88, Math.round(messageHeight || 160)));
            }
        };

        const clearMessageEditState = (message) => {
            message.isEditing_Message = false;
            delete message.editMessageContent;
            delete message.editMessageHeight;
            delete message.originalCot;
            delete message.originalUiTemplateUpdate;
            delete message.originalEditMessageContent;
        };

        const saveEditMessage = async (index) => {
            const msg = chatHistory.value[index];
            if (msg) {
                const contentChanged = String(msg.editMessageContent || '') !== String(msg.originalEditMessageContent || '');
                if (!contentChanged) {
                    clearMessageEditState(msg);
                    await saveChatHistoryNow();
                    showToast('消息未改动', 'success');
                    return;
                }
                let finalContent = msg.editMessageContent;
                if (msg.originalUiTemplateUpdate) {
                    finalContent = finalContent.trimEnd() + '\n\n' + msg.originalUiTemplateUpdate;
                }
                if (msg.originalCot) {
                    finalContent = msg.originalCot + '\n\n' + finalContent;
                }
                msg.content = finalContent;
                cancelBookSavesFrom(index);
                tavern.invalidate(index);
                delete msg.replySuggestions;
                delete msg.styleFilterHits;
                openStyleFilterMessageKey.value = '';
                clearMessageEditState(msg);
                abortConversationBackgroundWork();
                const snapshot = await ensureConversationMessageIds();
                const affectedTurn = snapshot.turns.find(turnInfo =>
                    turnInfo.sourceIndexes.includes(index)
                )?.turn || null;
                syncMemoryConversationBindings(snapshot, { backfill: true });
                await removeClassicMemoriesForConversationTurn(snapshot, affectedTurn);
                if (!await saveConversationMutationNow()) return;
                await saveMemorySettingsNow();
                if (affectedTurn && memorySettings.enabled) {
                    nextTick(startAutomaticMemoryPatrol);
                }
                showToast('消息已保存', 'success');
            }
        };

        const cancelEditMessage = (index) => {
            const msg = chatHistory.value[index];
            if (msg) {
                clearMessageEditState(msg);
            }
        };

        const markUiTemplateStatus = (state, message, targetMessageId = null) => {
            uiTemplateUpdateStatus.state = state;
            uiTemplateUpdateStatus.message = message;
            uiTemplateUpdateStatus.targetMessageId = targetMessageId;
        };

        const failUiTemplateAnalysis = (message, targetMessageId = null) => {
            markUiTemplateStatus('error', message, targetMessageId);
            showToast(message, 'error');
        };

        const startUiTemplateUpdateRun = () => {
            if (uiTemplateUpdateAbortController) {
                uiTemplateUpdateAbortController.abort();
            }
            uiTemplateUpdateAbortController = new AbortController();
            const seq = ++uiTemplateUpdateSeq;
            return { seq, signal: uiTemplateUpdateAbortController.signal };
        };

        const isUiTemplateUpdateRunCurrent = (seq, targetMessageId) => (
            seq === uiTemplateUpdateSeq
            && uiTemplateUpdateAbortController
            && !uiTemplateUpdateAbortController.signal.aborted
            && (!targetMessageId || chatHistory.value.some(msg => msg && msg.id === targetMessageId))
        );

        const abortUiTemplateUpdate = (targetMessageId = null) => {
            if (targetMessageId && uiTemplateUpdateStatus.targetMessageId && uiTemplateUpdateStatus.targetMessageId !== targetMessageId) return;
            if (uiTemplateUpdateAbortController) {
                uiTemplateUpdateAbortController.abort();
                uiTemplateUpdateAbortController = null;
            }
            uiTemplateUpdateSeq++;
            if (!targetMessageId || uiTemplateUpdateStatus.targetMessageId === targetMessageId) {
                markUiTemplateStatus('idle', '待命');
            }
        };

        const updateUiTemplatesFromChat = async ({ targetMessageId = null } = {}) => {
            if (!settings.uiTemplateEnabled) {
                markUiTemplateStatus('skipped', '未开启');
                return false;
            }
            if (!currentCharacter.value) {
                markUiTemplateStatus('skipped', '未选择角色卡');
                return false;
            }
            const templates = activeUiTemplates.value;
            if (!templates.length) {
                markUiTemplateStatus('skipped', '无启用模板');
                return false;
            }
            if (chatRoundStats.value.turns < 1) {
                markUiTemplateStatus('skipped', '对话不足');
                return false;
            }

            const targetMessage = targetMessageId
                ? chatHistory.value.find(msg => msg && msg.role === 'assistant' && msg.id === targetMessageId)
                : getLastAssistantMessage();
            if (!targetMessage) {
                markUiTemplateStatus('skipped', '无AI回复');
                return false;
            }
            if (!targetMessage.id) targetMessage.id = generateUUID();
            const lockedTargetMessageId = targetMessage.id;
            const targetMessageIndex = chatHistory.value.findIndex(msg => msg === targetMessage || msg.id === lockedTargetMessageId);
            const contextMessages = targetMessageIndex >= 0 ? chatHistory.value.slice(0, targetMessageIndex + 1) : chatHistory.value;

            const uiTemplateAnalysisDepth = Number(settings.uiTemplateAnalysisDepth);
            const normalizedUiTemplateAnalysisDepth = Number.isFinite(uiTemplateAnalysisDepth)
                ? Math.max(4, Math.min(10, uiTemplateAnalysisDepth))
                : 4;
            const recentMessages = postprocessChatHistory(contextMessages)
                .slice(-normalizedUiTemplateAnalysisDepth)
                .map(m => ({
                    role: m.role,
                    name: m.role === 'user' ? user.name : (m.name || currentCharacter.value.name),
                    content: replaceUserNamePlaceholder(appendMessageImageDescriptions(
                        m,
                        parseCot(stripUiTemplateUpdateBlock(getHistoryContent(m))).main
                    ))
                }));

            const fallbackModel = (settings.uiTemplateModel || '').trim();
            if (!fallbackModel) {
                markUiTemplateStatus('skipped', '未选模型');
                return false;
            }
            try {
                const updateRun = startUiTemplateUpdateRun();
                const isCurrentRun = () => isUiTemplateUpdateRunCurrent(updateRun.seq, lockedTargetMessageId);
                markUiTemplateStatus('running', '分析中', lockedTargetMessageId);
                const turn = getAssistantTurnAtIndex(targetMessageIndex);
                let hasChanges = false;
                let changedFieldCount = 0;
                let failedTemplateCount = 0;
                const failedTemplateIds = new Set();
                const pendingTemplateUpdates = [];

                const applyTemplateUpdates = (template, updates, model) => {
                    updates.forEach(update => {
                        const result = applyUiTemplateUpdateListToTemplate(template, [update], { model, turn });
                        if (result.changed) {
                            changedFieldCount += result.fieldCount;
                            hasChanges = true;
                        }
                    });
                };

                await Promise.all(templates.map(async (template) => {
                    const model = fallbackModel;
                    try {
                        const currentVariableJson = JSON.stringify(template.variableState || {}, null, 2);
                        const variableSchemaText = stringifyUiSchema(template.variableSchema).trim();
                        const result = await requestTrackedChatCompletion({
                            model, temperature: 0.4, stream: false,
                            messages: [
                                {
                                    role: 'system',
                                    content: replaceUserNamePlaceholder(BUILTIN_PROMPTS.buildUiTemplateAnalysisSystemPrompt({
                                        templateId: template.id,
                                        userInfo: buildUserInfoPrompt(),
                                        currentVariableJson,
                                        variableSchemaText,
                                        userName: user.name
                                    }))
                                },
                                { role: 'user', content: JSON.stringify({ recentMessages }, null, 2) }
                            ],
                            signal: updateRun.signal
                        }, 'ui_template');
                        if (!isCurrentRun()) return;
                        const content = parseCot(result.content).main;
                        const latestUiTemplateAnalysis = {
                            time: new Date().toISOString(),
                            model,
                            templateId: template.id,
                            templateName: template.name || template.id,
                            content: String(content)
                        };
                        window.__RPHubLastUiTemplateAnalysis = latestUiTemplateAnalysis;
                        console.info('[UI模板][副模型] 最新一次变量输出：', latestUiTemplateAnalysis);
                        const updateBlock = findUiTemplateUpdateBlock(content);
                        const parsed = parseUiTemplateUpdates(updateBlock ? updateBlock[1] : content, [template]);
                        const updates = normalizeUiTemplateUpdateList(parsed, [template]);
                        pendingTemplateUpdates.push({ template, updates, model });
                    } catch (e) {
                        if (updateRun.signal.aborted || !isCurrentRun()) return;
                        failedTemplateCount++;
                        failedTemplateIds.add(template.id);
                        console.warn(`[UI模板] ${template.name || template.id} 未成功:`, e.message);
                    }
                }));

                if (!isCurrentRun()) {
                    if (uiTemplateUpdateSeq === updateRun.seq) {
                        uiTemplateUpdateAbortController = null;
                        markUiTemplateStatus('idle', '待命');
                    }
                    return false;
                }
                pendingTemplateUpdates.forEach(({ template, updates, model }) => {
                    applyTemplateUpdates(template, updates, model);
                });

                const inserted = attachUiTemplateBlocksToLastAssistant({ excludeTemplateIds: failedTemplateIds, targetMessageId: lockedTargetMessageId });

                if (hasChanges) {
                    saveGlobalUiTemplateRuntimeForCharacter();
                    await saveData({ saveMemories: false });
                } else if (inserted) {
                    await saveChatHistoryNow();
                }
                if (failedTemplateCount) {
                    failUiTemplateAnalysis(`${failedTemplateCount} 个失败`, lockedTargetMessageId);
                } else if (hasChanges) {
                    markUiTemplateStatus('success', `更新 ${changedFieldCount} 项`, lockedTargetMessageId);
                } else {
                    markUiTemplateStatus('skipped', '无变化', lockedTargetMessageId);
                }
                if (uiTemplateUpdateSeq === updateRun.seq) {
                    uiTemplateUpdateAbortController = null;
                }
                return failedTemplateCount < templates.length;
            } catch (e) {
                if (e?.name === 'AbortError') {
                    return false;
                }
                uiTemplateUpdateAbortController = null;
                console.warn('[UI模板] 未成功:', e.message);
                const failedCount = templates.length;
                const message = `${failedCount} 个失败`;
                failUiTemplateAnalysis(message, lockedTargetMessageId);
                return false;
            }
        };



        const filterClassicMemoriesAsync = async (keepMemory) => {
            const source = classicMemories.value;
            const kept = [];
            for (let i = 0; i < source.length; i++) {
                if (keepMemory(source[i], i)) kept.push(source[i]);
                if (i > 0 && i % 512 === 0) await yieldToUi();
            }
            classicMemories.value = kept;
        };

        const removeClassicMemoriesForConversationTurn = async (snapshot, turn) => {
            if (!Number.isFinite(turn) || turn <= 0) return;
            const turnInfo = snapshot.turns[turn - 1];
            const assistantIds = new Set(getClassicTurnSourceIds(turnInfo, 'assistant'));
            classicMemories.value = classicMemories.value.flatMap(memory => {
                if (!isSecondaryClassicMemory(memory)) return [memory];
                const range = getClassicMemoryTurnRange(memory);
                const matchesSource = (memory.sourceAssistantIds || []).some(id => assistantIds.has(id));
                return matchesSource || (turn >= range.start && turn <= range.end)
                    ? getSecondaryClassicSourceMemories(memory)
                    : [memory];
            });
            return filterClassicMemoriesAsync(memory => {
                const memoryIds = memory.sourceAssistantIds || [];
                const matchesSource = memoryIds.some(id => assistantIds.has(id));
                return !matchesSource && Number(memory.turn) !== turn;
            });
        };

        const syncMemoryConversationBindings = (snapshot, { backfill = false } = {}) => {
            const turns = snapshot.turns;
            const turnByMessageId = new Map();
            const sourcesByTurn = new Map();
            turns.forEach(turnInfo => {
                const userIds = getClassicTurnSourceIds(turnInfo, 'user');
                const assistantIds = getClassicTurnSourceIds(turnInfo, 'assistant');
                const messageIds = [...new Set([...userIds, ...assistantIds])];
                sourcesByTurn.set(Number(turnInfo.turn), { userIds, assistantIds });
                messageIds.forEach(id => turnByMessageId.set(id, Number(turnInfo.turn)));
            });

            classicMemories.value.flatMap(memory => [memory, ...(memory.sourceMemories || [])]).forEach(memory => {
                if (backfill && !(memory.sourceUserIds || []).length && !(memory.sourceAssistantIds || []).length) {
                    const sources = sourcesByTurn.get(Number(memory.turn));
                    if (sources) {
                        memory.sourceUserIds = sources.userIds;
                        memory.sourceAssistantIds = sources.assistantIds;
                    }
                }
                const sourceIds = (memory.sourceAssistantIds || []).length
                    ? memory.sourceAssistantIds
                    : (memory.sourceUserIds || []);
                const liveTurns = sourceIds.map(id => turnByMessageId.get(id)).filter(Number.isFinite);
                if (!liveTurns.length) return;
                if (isSecondaryClassicMemory(memory)) {
                    memory.turnStart = Math.min(...liveTurns);
                    memory.turnEnd = Math.max(...liveTurns);
                    memory.turn = memory.turnEnd;
                } else {
                    memory.turn = liveTurns[0];
                }
            });
        };

        const playMessageActionFeedback = (event) => {
            const button = event?.currentTarget;
            if (!button) return;
            button.classList.remove('is-tapped');
            void button.offsetWidth;
            button.classList.add('is-tapped');
            setTimeout(() => {
                button.classList.remove('is-tapped');
                button.blur();
            }, 280);
        };

        const removeClassicMemoriesFromTurn = (firstRemovedTurn) => {
            classicMemories.value = trimClassicMemoriesToTurn(classicMemories.value, firstRemovedTurn - 1);
        };

        const deleteMessage = (index) => {
            const targetMessage = chatHistory.value[index];
            if (!targetMessage || !canDeleteMessage(index)) return;
            const deletesUserTurn = targetMessage.role === 'user';
            const message = deletesUserTurn
                ? '确定要删除该轮次吗？该轮的相关项也将一并删除。'
                : '确定要删除这条 AI 消息吗？该轮的相关项也将一并删除。';
            confirmAction(message, async () => {
                abortConversationBackgroundWork();
                const snapshot = await ensureConversationMessageIds();
                const removedIndexes = new Set([index]);
                if (deletesUserTurn) {
                    for (let nextIndex = index + 1; nextIndex < chatHistory.value.length; nextIndex++) {
                        const role = chatHistory.value[nextIndex]?.role;
                        if (role === 'user') break;
                        if (role === 'assistant' || role === 'system') removedIndexes.add(nextIndex);
                    }
                }
                const affectedTurnInfo = snapshot.turns.find(turnInfo =>
                    turnInfo.sourceIndexes.some(sourceIndex => removedIndexes.has(sourceIndex))
                );
                const affectedTurn = affectedTurnInfo?.turn || null;
                const removedMessageIds = new Set([...removedIndexes]
                    .map(messageIndex => chatHistory.value[messageIndex]?.id)
                    .filter(Boolean));
                recentGenerationTimes.value = recentGenerationTimes.value.filter(t => !removedMessageIds.has(t.id || t));
                const nextHistory = chatHistory.value.filter((_, messageIndex) => !removedIndexes.has(messageIndex));
                const uiCleanup = pruneUiTemplateChangesFromTurn(affectedTurn);
                if (affectedTurn) {
                    await removeClassicMemoriesForConversationTurn(snapshot, affectedTurn);
                }
                cancelBookSavesFrom(index);
                chatHistory.value = nextHistory;
                tavern.invalidate(index);
                restoreSecondaryClassicMemoriesForTurnCount(chatRoundStats.value.turns);
                if (!await saveConversationMutationNow({ saveTemplateRuntime: uiCleanup.logs > 0 || uiCleanup.blocks > 0 })) return;
                await saveMemorySettingsNow();
                const deletedLabel = deletesUserTurn ? '该轮次' : 'AI 消息';
                showToast(`${deletedLabel}已删除，相关项已一并清除`, 'success');
            });
        };

        const regenerateMessage = async (index) => {
            if (isGenerating.value) return;

            const startTime = Date.now(); // Record click time
            const startRegenerationStatus = () => {
                isGenerating.value = true;
                isReceiving.value = false;
                isThinking.value = false;
                currentWaitTime.value = '0.0';
            };

            const msg = chatHistory.value[index];

            if (msg.role === 'user') {
                startRegenerationStatus();
                // 如果是用户消息，直接基于当前上下文生成（重试/继续）
                abortConversationBackgroundWork();
                // 末尾用户消息还没有回复，已完成的上一轮记忆必须保留。
                const snapshot = await ensureConversationMessageIds();
                syncMemoryConversationBindings(snapshot, { backfill: true });
                removeClassicMemoriesFromTurn(snapshot.turns.length + 1);
                try {
                    await saveClassicMemoriesNow();
                } catch {
                    isGenerating.value = false;
                    showToast('记忆保存失败，请重试', 'error');
                    return;
                }
                await generateResponse(startTime, { reuseGeneratingState: true });
            } else {
                // 如果是 AI 消息，删除它（及之后）然后重新生成
                confirmAction('确定要重新生成这条消息吗？该楼层的记忆将被清除。', async () => {
                    startRegenerationStatus();
                    abortConversationBackgroundWork();
                    // 计算被删除区间的 assistant 轮次，只删除 >= 该轮次的记忆
                    const snapshot = await ensureConversationMessageIds();
                    syncMemoryConversationBindings(snapshot, { backfill: true });
                    const turnAtIndex = getConversationTurnAtIndexFromSnapshot(snapshot, index);
                    removeClassicMemoriesFromTurn(turnAtIndex);
                    const uiCleanup = pruneUiTemplateChangesFromTurn(turnAtIndex);
                    // Remove timing record for the message being regenerated
                    if (msg.id) {
                        recentGenerationTimes.value = recentGenerationTimes.value.filter(t => (t.id || t) !== msg.id);
                    }
                    cancelBookSavesFrom(index);
                    chatHistory.value = chatHistory.value.slice(0, index);
                    syncMemoryConversationBindings(buildConversationTurnSnapshot());
                    removeOrphanedUiTemplateCorrections();
                    if (!await saveConversationMutationNow({ saveTemplateRuntime: uiCleanup.logs > 0 || uiCleanup.blocks > 0 })) {
                        isGenerating.value = false;
                        return;
                    }
                    await generateResponse(startTime, { reuseGeneratingState: true });
                });
            }
        };

        const getEnabledActiveTools = () => normalizeActiveTools()
            .filter(tool => tool.enabled !== false);

        const isWebActiveTool = (tool) => tool?.type === ACTIVE_TOOL_WEB_TYPE;

        const getActiveToolDisplayDescription = (tool) => tool?.displayDescription || '暂无说明';

        const appendActiveToolReminderToLatestUserMessage = (msgArray) => {
            const reminder = getActiveToolLatestUserReminder();
            const latestUserMessage = msgArray.findLast(message => {
                const content = String(message?.content || '');
                return message?.role === 'user'
                    && content.trim()
                    && !isRoleMemoryContextContent(content);
            });
            if (!latestUserMessage) return msgArray;

            const currentContent = String(latestUserMessage.content || '').trimEnd();
            if (!currentContent.includes(reminder)) {
                latestUserMessage.content = currentContent
                    ? `${currentContent}\n${reminder}`
                    : reminder;
            }
            return msgArray;
        };

        const buildActiveToolDefinitions = (tools) => tools.map(tool => ({
            type: 'function',
            function: {
                name: tool.callName,
                description: tool.resultCount ? `${tool.description} 每次最多返回 ${tool.resultCount} 条。` : tool.description,
                parameters: tool.type === ACTIVE_TOOL_RANDOM_TYPE ? {
                    type: 'object',
                    properties: {
                        min: { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER, description: '随机整数的下限，包含该值。' },
                        max: { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER, description: '随机整数的上限，包含该值，不小于 min。' },
                        choices: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, description: '自定义候选名称，从中等概率抽取一项；与 min、max 二选一，不可同时传入。' },
                        reason: { type: 'string', description: '可选，一句话说明随机判定的用途。' }
                    },
                    additionalProperties: false
                } : {
                    type: 'object',
                    properties: {
                        query: { type: 'string', description: isWebActiveTool(tool) ? '具体搜索词，或需要读取的真实网页 URL。' : '前文原文中可能出现的关键词。' },
                        reason: { type: 'string', description: '可选，一句话说明检索用途。' }
                    },
                    required: ['query'],
                    additionalProperties: false
                }
            }
        }));

        const buildActiveToolSystemPrompt = (tools) => {
            if (tools.length === 0) return '';
            return BUILTIN_PROMPTS.buildActiveToolSystemPrompt({
                tools,
                reminder: getActiveToolLatestUserReminder(),
                aggressivenessLabel: getActiveToolAggressivenessLabel(),
                maxRounds: ACTIVE_TOOL_MAX_AUTO_CONTINUE
            });
        };
        const usesThinkingCotTag = (model) => /(?:deepseek|glm|kimi)/i.test(String(model || ''));
        const getMessageThinkingText = (message, includeNativeReasoning = true) => {
            const parts = includeNativeReasoning ? [String(message?.reasoning || '').trim()] : [];
            parts.push(parseMessage(message).rawCot);
            return [...new Set(parts)].filter(Boolean).join('\n\n');
        };
        const wrapAnalysis = (tag, text) => text
            ? `<${tag}>\n${text.replace(/<\s*\/?\s*(?:thinking|think|cot)\s*>/gi, '')}\n</${tag}>\n`
            : '';
        const appendNextResponsePrompt = (messageList, { cotEnabled = false, useThinkingTag = false, writingStylePrompt = '', replyInTool = false } = {}) => {
            const target = messageList.findLast(message => (
                message?.role === 'user'
                && Array.isArray(message._sourceIndexes)
                && message._sourceIndexes.length > 0
            ));
            if (!target) return;

            const prompt = BUILTIN_PROMPTS.buildNextResponsePrompt({
                autoImageGenEnabled: isAutoImageGenEnabled.value,
                cotEnabled,
                imageGenCount: settings.imageGenCount,
                memoryEnabled: memorySettings.enabled,
                useThinkingTag,
                writingStylePrompt,
                storyPanelsEnabled: isStoryPanelsEnabled.value,
                uiTemplateEnabled: isUiTemplateAnalysisEnabled()
            });
            const replyToolReminder = replyInTool
                ? `(${BUILTIN_PROMPTS.replyToolInstruction.replace(/。$/, '')})` : '';
            target.content = `${String(target.content || '').trimEnd()}${replyToolReminder}\n\n${prompt}`;
        };
        const generateResponse = async (startTime = null, options = {}) => {
            const reuseGeneratingState = options.reuseGeneratingState === true;
            if (isGenerating.value && !reuseGeneratingState) return;
            const activeToolDepth = Number(options.activeToolDepth) || 0;
            const continueAssistantMessageId = options.continueAssistantMessageId || null;
            const continuationToolCallId = options.continuationToolCallId || null;
            // A model switch also rewrites built-in presets. Keep both stable through tool continuations.
            const chatRequest = options.chatRequest || {
                api: {
                    ...resolveModel('model'), replyInTool: isTruncationEnabled.value,
                    temperature: settings.temperature, stream: settings.stream
                },
                presets: presets.value.map(normalizePreset).filter(p => isPresetEnabled(p) && p.content.trim())
            };
            const requestModel = chatRequest.api.model;
            const obfuscateInput = /gemini/i.test(String(requestModel || ''));
            const latestUserMessage = [...chatHistory.value].reverse().find(message => message?.role === 'user');
            const latestUserIndex = chatHistory.value.indexOf(latestUserMessage);
            const requestTools = activeToolDepth < ACTIVE_TOOL_MAX_AUTO_CONTINUE
                ? getEnabledActiveTools().filter(tool => !latestUserMessage?.anko || tool.type !== ACTIVE_TOOL_RANDOM_TYPE) : [];
            const shouldPromptForTools = activeToolDepth === 0 && requestTools.length > 0;

            if (!currentCharacter.value) {
                showToast('请先选择一个角色', 'error');
                return;
            }

            const openingSourceMessage = chatHistory.value[0]?.role === 'assistant' ? chatHistory.value[0] : null;
            if (openingSourceMessage && !openingSourceMessage.greetingLocked) {
                openingSourceMessage.greetingLocked = true;
                scheduleChatHistorySave();
            }
            const continuationTargetMessage = continueAssistantMessageId
                ? chatHistory.value.find(msg => msg && msg.role === 'assistant' && msg.id === continueAssistantMessageId) || null
                : null;
            if (!continuationTargetMessage && activeToolDepth === 0) {
                resetActiveToolResultContext();
            }

            isGenerating.value = true;
            // 工具续写时内容会回填到旧气泡里，这里先占住“已在接收”的状态，
            // 避免底部全局 typing 占位气泡冒出来。
            isReceiving.value = !!continuationTargetMessage;
            isThinking.value = false;
            const isToolContinuation = !!(continuationTargetMessage && continuationToolCallId);
            activeToolContinuationMessageId.value = isToolContinuation ? continuationTargetMessage.id : null;
            activeToolContinuationToolCallId.value = isToolContinuation ? continuationToolCallId : null;
            activeToolContinuationHasResponse.value = false;
            abortController.value = new AbortController();
            let generationStartTime = startTime || Date.now();

            // Start Timer
            const startTimer = () => {
                if (waitTimer) clearInterval(waitTimer);
                currentWaitTime.value = '0.0';
                waitTimer = setInterval(() => {
                    const now = Date.now();
                    currentWaitTime.value = ((now - generationStartTime) / 1000).toFixed(1);
                }, 100);
            };
            startTimer(); // Start timer immediately upon request initiation
            // 组装上下文是一段较长的同步计算，先让刚发出的气泡和等待动画画到屏幕上。
            await yieldToUi();


            // --- Advanced World Info Processing ---
            const tavernPrompts = await tavern.prepare();

            // 中途检索的 assistant 已由原生调用消息携带，不能再作为普通聊天重复注入。
            const postprocessedChatHistory = postprocessChatHistory(continuationTargetMessage
                ? chatHistory.value.map(message => message === continuationTargetMessage ? null : message)
                : chatHistory.value);
            const {
                entries: budgetedEntries,
                groups: wiGroups,
                triggerMap: triggeredEntries
            } = resolveWorldInfoEntries(tavern.worldbook(worldInfo.value), postprocessedChatHistory, worldInfoSettings, getHistoryContent,
                tavernPrompts.filter(prompt => prompt.scan).map(prompt => prompt.content).join('\n'));

            // Construct Prompt Parts
            const enabledPresets = chatRequest.presets
                .map(p => ({ ...p, content: tavern.expand(p.content) }));
            const writingStylePresets = enabledPresets.filter(p => p.name === BUILTIN_PRESETS.writingStyle.name);
            const cotPresets = enabledPresets.filter(p => p.name === 'COT');
            const systemPresets = enabledPresets.filter(p => p.name !== 'COT'
                && (p.role === 'system' || p.name === BUILTIN_PRESETS.writingStyle.name));
            const messagePresets = enabledPresets.filter(p => p.name !== 'COT'
                && p.name !== BUILTIN_PRESETS.writingStyle.name
                && (p.role === 'user' || p.role === 'assistant'));
            const systemPresetPrompt = systemPresets
                .filter(p => p.name === '破限')
                .map(p => p.content)
                .join('\n\n');
            const otherPresets = systemPresets.filter(p => p.name !== '破限');

            const charPrompt = tavern.expand(getCurrentCharacterPrompt());
            const mesExample = tavern.expand(currentCharacter.value.mes_example);

            let userPrompt = buildUserInfoPrompt();

            // Helper to join content with comments
            const joinContent = (entries) => entries.map(e => `[${e.comment || 'Entry'}]\n${e.content}`).join('\n\n');
            // Build System Prompt
            let systemPromptParts = [];

            // 1. Presets (只有设定环境的破限预设保留在 system 中)
            if (systemPresetPrompt) systemPromptParts.push(systemPresetPrompt);

            // 2. System Top WI
            if (wiGroups.system_top.length > 0) systemPromptParts.push(joinContent(wiGroups.system_top));

            // 3. Global Notes
            if (wiGroups.global_note.length > 0) systemPromptParts.push(joinContent(wiGroups.global_note));

            // 4. Other Presets (辅助约束 - 提前于角色设定)
            if (otherPresets.length > 0) {
                systemPromptParts.push(`[System Presets]\n${otherPresets.map(p => p.content).join('\n\n---\n\n')}`);
            }

            // 5. Character pre-dialogue context (user side)
            const characterPreludeParts = [];
            if (wiGroups.before_char.length > 0) {
                characterPreludeParts.push(joinContent(wiGroups.before_char));
            }
            let charDefinitionParts = [`[Character]`, charPrompt];
            if (mesExample && mesExample.trim()) {
                charDefinitionParts.push(mesExample);
            }
            characterPreludeParts.push(charDefinitionParts.join('\n\n'));
            if (wiGroups.after_char.length > 0) {
                characterPreludeParts.push(joinContent(wiGroups.after_char));
            }
            const characterPreludePrompt = characterPreludeParts.join('\n\n');

            // 6. User Info (Moved to end)
            systemPromptParts.push(userPrompt);

            // 7. 记忆引用：正文承接某条总结记忆时在句末标注编号，界面据此展示判断依据。
            // 聊天还没超过保留楼层时上下文里没有总结记忆，不发送引用要求。
            const memoryCitationEnabled = memorySettings.enabled && classicMemories.value.length > 0
                && postprocessedChatHistory.length > memorySettings.summaryKeepFloors;
            if (memoryCitationEnabled) systemPromptParts.push(BUILTIN_PROMPTS.memoryCitationInstruction);

            const activeToolPrompt = buildActiveToolSystemPrompt(requestTools);
            if (activeToolPrompt) systemPromptParts.push(activeToolPrompt);
            else if (activeToolDepth > 0) systemPromptParts.push('本轮工具调用已结束，请依据已有结果完成回复，不再调用工具；无法确认的信息明确说明。');

            const uiTemplateContextPrompt = buildUiTemplateContextSystemPrompt();
            if (uiTemplateContextPrompt) systemPromptParts.push(uiTemplateContextPrompt);

            const mainModelUiTemplatePrompt = buildMainModelUiTemplateUpdatePrompt();
            if (mainModelUiTemplatePrompt) systemPromptParts.push(mainModelUiTemplatePrompt);

            if (cotPresets.length > 0) {
                const cotContent = cotPresets.map(p => p.content).join('\n\n---\n\n');
                systemPromptParts.push(memoryCitationEnabled ? cotContent : cotContent.replace(`${BUILTIN_PROMPTS.memoryCitationCotLine}\n`, ''));
            }

            const systemPrompt = systemPromptParts.join('\n\n');
            const systemWorldInfo = [
                ...wiGroups.system_top,
                ...wiGroups.global_note
            ];

            // Base Messages
            let messages = [
                {
                    role: 'system',
                    content: systemPrompt,
                    _worldInfoEntries: systemWorldInfo
                }
            ];

            let safeTargetLimit = 1;
            messagePresets.forEach(preset => {
                messages.push({
                    role: preset.role,
                    content: preset.content
                });
            });
            safeTargetLimit += messagePresets.length;

            if (characterPreludePrompt) {
                messages.push({
                    role: 'user',
                    content: characterPreludePrompt,
                    _worldInfoEntries: [
                        ...wiGroups.before_char,
                        ...wiGroups.after_char
                    ]
                });
                safeTargetLimit += 1;
            }

            // The session's first message is the snapshot, even after the card is edited.
            const useThinkingTag = usesThinkingCotTag(requestModel);
            const retainedThinkingTag = useThinkingTag ? 'thinking' : 'cot';
            const openingThinking = openingSourceMessage && cotPresets.length > 0
                ? wrapAnalysis(retainedThinkingTag, BUILTIN_PROMPTS.buildOpeningAnalysisContent({
                    memoryEnabled: memorySettings.enabled,
                    uiTemplateEnabled: isUiTemplateAnalysisEnabled(),
                    characterName: currentCharacter.value.name
                }))
                : '';

            // 记忆压缩：一次总结替换旧 AI 消息；二次总结合并每五轮中有效的记忆。
            const recentThinkingByMessage = new Map();
            if (cotPresets.length > 0) {
                for (let index = chatHistory.value.length - 1; index >= 0 && recentThinkingByMessage.size < 2; index--) {
                    const source = chatHistory.value[index];
                    if (source?.role !== 'assistant' || source === openingSourceMessage || source === continuationTargetMessage) continue;
                    const thinking = getMessageThinkingText(source, useThinkingTag);
                    if (thinking) recentThinkingByMessage.set(source, thinking);
                }
            }
            let chatHistoryForContext = postprocessedChatHistory.map((message, index) => ({
                ...message,
                _contextFloor: index + 1
            }));

            if (memorySettings.enabled
                && classicMemories.value.length > 0) {
                const candidateCount = Math.max(0, chatHistoryForContext.length - memorySettings.summaryKeepFloors);
                if (candidateCount > 0) {
                    const { turns } = buildConversationTurnSnapshot(chatHistoryForContext, { alreadyPostprocessed: true });
                    const { groups, singles } = groupContextMemories(turns, candidateCount);
                    const removableIndices = new Set();
                    groups.forEach(({ memory, turns }) => {
                        const [retainedUserIndex, retainedAssistantIndex] = turns.at(-1).messageIndexes;
                        for (let i = 0; i < turns.length - 1; i++) {
                            for (const index of turns[i].messageIndexes) removableIndices.add(index);
                        }
                        chatHistoryForContext[retainedUserIndex] = {
                            ...chatHistoryForContext[retainedUserIndex],
                            content: getClassicSecondaryMemoryMarker(memory),
                            _sourceIndexes: [],
                            _preventContextMerge: true,
                            _classicMemory: true,
                            _suppressUiTemplateCorrection: true
                        };
                        chatHistoryForContext[retainedAssistantIndex] = {
                            ...chatHistoryForContext[retainedAssistantIndex],
                            content: memory.summary,
                            _memoryNo: memory.no,
                            _classicMemory: true,
                            _sourceIndexes: []
                        };
                    });

                    singles.forEach(({ memory, turn }) => {
                        const [userIndex, assistantIndex] = turn.messageIndexes;
                        chatHistoryForContext[userIndex]._suppressUiTemplateCorrection = true;
                        chatHistoryForContext[assistantIndex] = {
                            ...chatHistoryForContext[assistantIndex],
                            content: memory.summary,
                            _memoryNo: memory.no,
                            _classicMemory: true,
                            _sourceIndexes: []
                        };
                    });
                    if (removableIndices.size > 0) {
                        chatHistoryForContext = chatHistoryForContext.filter((_, index) => !removableIndices.has(index));
                    }
                }
            }

            let generatedAssistantMessageId = null;
            let assistantMessage = null;
            let continuingAssistantMessage = continuationTargetMessage;
            let continuationToolCall = null;
            let continuationContentStarted = false;
            let continuationReasoningStarted = false;
            let generationFailed = false;
            let wasCancelled = false;
            let toolResponse = null;
            const requestToolUis = new Map();
            const requestSignal = abortController.value.signal;

            if (continuingAssistantMessage && continuationToolCallId && Array.isArray(continuingAssistantMessage.toolCalls)) {
                continuationToolCall = continuingAssistantMessage.toolCalls.find(call => call && call.id === continuationToolCallId) || null;
                if (continuationToolCall && typeof continuationToolCall.reasoning !== 'string') continuationToolCall.reasoning = '';
            }

            const prepareAssistantMessageForAppend = (message) => {
                delete message.responseError;
                if (!message.id) message.id = generateUUID();
                if (typeof message.content !== 'string') message.content = '';
                if (typeof message.reasoning !== 'string') message.reasoning = '';
                if (message.isCotOpen === undefined) message.isCotOpen = false;
                if (message.isReasoningOpen === undefined) message.isReasoningOpen = true;
                if (message.isReasoningUserToggled === undefined) message.isReasoningUserToggled = false;
                if (message.isReasoningAutoCollapsed === undefined) message.isReasoningAutoCollapsed = false;
                message.shouldAnimate = !continuingAssistantMessage;
                return message;
            };

            const appendAssistantText = (message, field, text) => {
                const isContinuation = continuingAssistantMessage && message.id === continuingAssistantMessage.id;
                const startedKey = field === 'reasoning' ? 'continuationReasoningStarted' : 'continuationContentStarted';
                const hasStarted = field === 'reasoning' ? continuationReasoningStarted : continuationContentStarted;

                const existing = String(message[field] || '');
                const appendValue = isContinuation && field === 'content' && !hasStarted
                    ? String(text).replace(/^\s+/, '')
                    : text;
                if (!appendValue) return;

                if (isContinuation && !hasStarted && existing.trim()) {
                    message[field] = existing.replace(/\s+$/, '') + '\n\n' + appendValue;
                } else {
                    message[field] = existing + appendValue;
                }

                if (isContinuation && !hasStarted) {
                    if (startedKey === 'continuationReasoningStarted') continuationReasoningStarted = true;
                    else continuationContentStarted = true;
                }
                if (isContinuation) activeToolContinuationHasResponse.value = true;
            };

            const createAssistantMessage = (content = '', reasoning = '') => reactive({
                role: 'assistant',
                name: currentCharacter.value.name,
                generatedBy: { providerId: chatRequest.api.providerId, model: requestModel },
                content: content || '',
                reasoning: reasoning || '',
                id: generateUUID(),
                shouldAnimate: true,
                isCotOpen: false,
                isReasoningOpen: true,
                isReasoningUserToggled: false,
                isReasoningAutoCollapsed: false
            });

            const ensureAssistantMessage = (content = '', reasoning = '') => {
                if (assistantMessage) return assistantMessage;
                if (continuingAssistantMessage) {
                    assistantMessage = prepareAssistantMessageForAppend(continuingAssistantMessage);
                    if (reasoning) appendAssistantText(assistantMessage, 'reasoning', reasoning);
                    if (content) appendAssistantText(assistantMessage, 'content', content);
                    isReceiving.value = true;
                    return assistantMessage;
                }

                assistantMessage = createAssistantMessage(content, reasoning);
                chatHistory.value.push(assistantMessage);
                isReceiving.value = true;
                return assistantMessage;
            };

            try {
                await forEachHistoryMessage(chatHistoryForContext, requestSignal, m => {
                    const sourceIndexes = Array.isArray(m._sourceIndexes) ? m._sourceIndexes : [];
                    const sourceMessages = sourceIndexes.length > 0
                        ? sourceIndexes.map(sourceIndex => chatHistory.value[sourceIndex]).filter(source => source && source.role === m.role)
                        : [m];
                    const cleanSourceContent = (source) => {
                        // Remove internal thinking/COT from history before sending, then restore only the retained recent blocks.
                        const parsedData = parseMessage(source);
                        let content = stripUiTemplateContextInjection(parsedData.main);
                        if (!settings.uiTemplateEnabled || !settings.uiTemplateMainModelAnalysis) content = stripUiTemplateUpdateBlock(content);
                        content = stripMemoryCitations(stripDisabledImageGenContext(stripNextResponsePrompt(content)));
                        const recentThinking = source.role === 'assistant' ? recentThinkingByMessage.get(source) : '';
                        if (recentThinking) content = `${wrapAnalysis(retainedThinkingTag, recentThinking)}${content}`;
                        if (source === openingSourceMessage && openingThinking) content = `${openingThinking}${content}`;
                        if (source.role === 'user') content = appendMessageImageDescriptions(source, content);
                        if (settings.uiTemplateEnabled
                            && settings.uiTemplateMainModelAnalysis
                            && source.role === 'user'
                            && !m._suppressUiTemplateCorrection
                            && source.uiTemplateCorrection) {
                            content = `${BUILTIN_PROMPTS.buildMainModelUiTemplateCorrectionPrompt({
                                failureSummary: source.uiTemplateCorrection.summary,
                                failureReason: source.uiTemplateCorrection.reason
                            })}\n\n${content.trimStart()}`;
                        }
                        return content.trim();
                    };
                    const cleanContent = sourceMessages
                        .map(cleanSourceContent)
                        .filter(Boolean)
                        .join('\n\n');

                    if (!cleanContent && !Number.isInteger(m._memoryNo)) return;
                    messages.push({
                        role: m.role === 'user' ? 'user' : 'assistant',
                        name: m.name || (m.role === 'user' ? user.name : currentCharacter.value.name),
                        // 总结前带上编号（清理引用标记之后再加），召回片段用同一编号，模型才能在正文里引用。
                        content: Number.isInteger(m._memoryNo) ? `[M${m._memoryNo}]\n${cleanContent}` : cleanContent,
                        _sourceIndexes: sourceIndexes,
                        _contextFloor: m._contextFloor,
                        _preventContextMerge: m._preventContextMerge === true,
                        // 被记忆替换的楼层（总结和合并标记），查看器把它们算作记忆而不是原文。
                        _classicMemory: m._classicMemory === true
                    });
                });
                appendPendingUiTemplateCorrection(messages);
                appendNextResponsePrompt(messages, {
                    replyInTool: chatRequest.api.replyInTool,
                    cotEnabled: cotPresets.length > 0,
                    useThinkingTag,
                    writingStylePrompt: writingStylePresets
                        .map(preset => preset.content
                            .replace(/^\s*<writing_style>\s*/i, '')
                            .replace(/\s*<\/writing_style>\s*$/i, ''))
                        .concat(/deepseek/i.test(requestModel) ? '正文最少700字。' : [])
                        .join('\n\n')
                });

                // 世界书与其他提示处理完成后，再把召回附在最新用户消息末尾。
                messages = injectContextMessages({
                    messages,
                    worldInfoGroups: wiGroups,
                    safeTargetLimit
                });
                if (shouldPromptForTools) messages = appendActiveToolReminderToLatestUserMessage(messages);
                if (tavernPrompts.length) messages = tavern.inject(messages, tavernPrompts, safeTargetLimit);
                messages = postprocessContextMessages(messages);
                await forEachHistoryMessage(messages, requestSignal, (message, index) => {
                    message.content = processRegex(message.content, {
                        isPrompt: true,
                        message,
                        role: message.role,
                        depth: messages.length - 1 - index
                    });
                });

                // 召回与主请求共用取消处理，避免停止时遗漏状态和计时器的清理。
                if (memorySettings.enabled && memorySettings.mode === MEMORY_MODE_ENHANCED) {
                    const recalled = await selectEnhancedMemories(requestSignal);
                    messages = appendEnhancedMemoryRecall(messages, recalled);
                }
                if (requestSignal.aborted) throw createAbortReason();

                // 最后再搬移整条用户消息，连同世界书、召回和本轮附加要求一起交给工具。
                const inputIndex = obfuscateInput ? messages.findIndex(message => message.role === 'user'
                    && message._sourceIndexes?.includes(latestUserIndex)
                    && getMessageImages(message).length === 0) : -1;
                if (inputIndex >= 0) {
                    const inputMessage = messages[inputIndex];
                    const [inputCall, inputResult] = buildUserInputToolMessages(inputMessage.content, `call_${generateUUID()}`);
                    inputMessage.content = '读取 read_user_input 的返回内容，作为本轮用户输入继续回复。'
                        + (chatRequest.api.replyInTool ? `(${BUILTIN_PROMPTS.replyToolInstruction.replace(/。$/, '')})` : '');
                    for (const key of ['_worldInfoEntries', '_enhancedMemoryRecallCount']) {
                        inputResult[key] = inputMessage[key];
                        delete inputMessage[key];
                    }
                    messages.splice(inputIndex + 1, 0, inputCall, inputResult);
                }

                // 必须在正则、角色合并和记忆处理之后追加，保留 tool_call_id 及服务端签名。
                messages.push(...activeToolMessages);
                // 上下文查看器的数据只给弹窗用，长对话里整理一次要上百毫秒，等请求发出后再做。
                const contextViewerInput = { messages, budgetedEntries, triggeredEntries, postprocessedChatHistory, worldInfoSettings, getHistoryContent };
                const inputPrompt = inputIndex >= 0 ? messages[inputIndex].content : '';
                const apiMessages = messages.map(({ role, name, content, _sourceIndexes, tool_calls, tool_call_id, reasoning_content, reasoning, reasoning_details, extra_content }) => ({
                    role,
                    name,
                    content: buildChatMessageContent({ role, _sourceIndexes }, content),
                    ...(tool_calls ? { tool_calls } : {}),
                    ...(tool_call_id ? { tool_call_id } : {}),
                    ...(reasoning_content ? { reasoning_content } : {}),
                    ...(reasoning ? { reasoning } : {}),
                    ...(reasoning_details ? { reasoning_details } : {}),
                    ...(extra_content ? { extra_content } : {})
                }));
                const prepareRequest = () => {
                    if (inputIndex >= 0) {
                        // UUID 转成零宽字符，每次实际请求（含自动重试）生成新的前缀。
                        const alphabet = '\u200B\u200C\u200D\u2060';
                        const prefix = [...generateUUID().replace(/-/g, '')].map(char => {
                            const value = parseInt(char, 16);
                            return alphabet[value >> 2] + alphabet[value & 3];
                        }).join('');
                        messages[inputIndex].content = apiMessages[inputIndex].content = prefix + inputPrompt;
                    }
                    setTimeout(() => {
                        const contextViewerState = buildContextViewerState(contextViewerInput);
                        lastContextMessages.value = contextViewerState.contextMessages;
                        lastTriggeredWorldInfos.value = contextViewerState.triggeredWorldInfos;
                    }, 0);
                };
                const responseResult = await requestTrackedChatCompletion({
                    ...chatRequest.api,
                    messages: apiMessages,
                    onBeforeRequest: prepareRequest,
                    logResponse: true,
                    tools: buildActiveToolDefinitions(requestTools),
                    requireTool: shouldPromptForTools && getActiveToolAggressiveness() === 'force',
                    signal: requestSignal,
                    onDelta: async ({ content: rawContent, reasoning, toolCalls }) => {
                        const content = (!assistantMessage && !String(rawContent).trim()) ? '' : rawContent;
                        if (!content && !reasoning && !toolCalls?.length) return;

                        let seededContent = false;
                        let seededReasoning = false;
                        if (!assistantMessage) {
                            assistantMessage = ensureAssistantMessage(content, reasoning);
                            seededContent = !!content;
                            seededReasoning = !!reasoning;
                            if (seededReasoning) {
                                isThinking.value = true;
                            }
                            if (seededContent && !reasoning) {
                                isThinking.value = false;
                                collapseNativeReasoning(assistantMessage);
                            }
                            await nextTick();
                        }
                        if (reasoning && !seededReasoning) {
                            // 原生思考中的文字标签不能改变 API 已指定的通道。
                            appendAssistantText(assistantMessage, 'reasoning', reasoning);
                            isThinking.value = true;
                        }
                        if (content && !seededContent) {
                            appendAssistantText(assistantMessage, 'content', content);
                            isThinking.value = false;
                            collapseNativeReasoning(assistantMessage);
                        }
                        if (toolCalls?.length) syncNativeActiveToolUis(assistantMessage, toolCalls, requestToolUis, requestTools);
                    }
                }, activeToolDepth > 0 ? 'tool_continuation' : 'chat');
                if (requestSignal.aborted) throw createAbortReason();
                if (activeToolDepth > 0 && !responseResult.toolCalls.length && !responseResult.content.trim()) {
                    throw new Error('工具调用完成，但 API 未返回正文，请重新尝试。');
                }
                if (!responseResult.isStream) {
                    const { content, reasoning } = responseResult;
                    isThinking.value = !!(reasoning && !content);
                    if (content || reasoning) {
                        assistantMessage = ensureAssistantMessage(content, reasoning);
                        const hasReasoning = !!String(assistantMessage.reasoning || '').trim();
                        const hasContent = !!String(assistantMessage.content || '').trim();
                        isThinking.value = hasReasoning && !hasContent;
                        const hasReasoningAndContent = hasReasoning && hasContent;
                        if (!continuingAssistantMessage) {
                            assistantMessage.isReasoningOpen = !hasReasoningAndContent;
                            assistantMessage.isReasoningAutoCollapsed = hasReasoningAndContent;
                        } else if (hasReasoningAndContent) {
                            collapseNativeReasoning(assistantMessage);
                        }
                    }
                }
                if (responseResult.toolCalls.length) {
                    assistantMessage = ensureAssistantMessage();
                    syncNativeActiveToolUis(assistantMessage, responseResult.toolCalls, requestToolUis, requestTools, true);
                    toolResponse = responseResult;
                    activeToolHandoffPending.value = true;
                }
                const duration = Date.now() - generationStartTime;

                if (assistantMessage) {
                    generatedAssistantMessageId = assistantMessage.id;
                    if (!toolResponse && settings.uiTemplateEnabled && settings.uiTemplateMainModelAnalysis) {
                        applyMainModelUiTemplateUpdates(assistantMessage, requestModel);
                    }

                    recentGenerationTimes.value.push({ id: assistantMessage.id, duration });
                    if (recentGenerationTimes.value.length > 5) recentGenerationTimes.value.shift();
                }
            } catch (error) {
                generationFailed = true;
                for (const toolUi of requestToolUis.values()) {
                    toolUi.status = 'error';
                    toolUi.error = error.name === 'AbortError' ? '生成已中止' : (error.message || '工具调用未完整返回');
                }
                const cancelled = error.name === 'AbortError';
                const errorMessage = cancelled ? '生成已中止' : (error.message || '生成失败');
                const targetMessage = assistantMessage || continuingAssistantMessage;
                if (cancelled) {
                    wasCancelled = true;
                    showToast('生成已中止', 'info');
                    isThinking.value = false;
                }
                if (targetMessage) {
                    appendAssistantResponseError(targetMessage, errorMessage);
                    if (continuingAssistantMessage) activeToolContinuationHasResponse.value = true;
                } else {
                    chatHistory.value.push({ role: 'system', name: currentCharacter.value.name, content: errorMessage, skipReveal: true, shouldAnimate: true });
                }
            } finally {
                if (assistantMessage?.content) {
                    const styleFilterHits = [];
                    assistantMessage.content = filterBlockedStyleText(assistantMessage.content, {
                        log: true,
                        collect: styleFilterHits
                    });
                    const previousHits = continuingAssistantMessage && Array.isArray(assistantMessage.styleFilterHits)
                        ? assistantMessage.styleFilterHits
                        : [];
                    const combinedHits = [...previousHits, ...styleFilterHits]
                        .map(normalizeStyleFilterHit)
                        .filter(Boolean);
                    if (combinedHits.length) assistantMessage.styleFilterHits = combinedHits;
                    else delete assistantMessage.styleFilterHits;
                }
                if (continuationToolCall && continuationToolCall.status === 'continuing') {
                    continuationToolCall.status = 'done';
                }
                collapseActiveNativeReasoning();
                tavern.finished(wasCancelled || requestSignal.aborted || generationFailed);
                await saveChatHistoryNow();
                isThinking.value = false;
                isGenerating.value = false;
                isReceiving.value = false;
                if (!continueAssistantMessageId || activeToolContinuationMessageId.value === continueAssistantMessageId) {
                    activeToolContinuationMessageId.value = null;
                    activeToolContinuationToolCallId.value = null;
                    activeToolContinuationHasResponse.value = false;
                }
                abortController.value = null;
                if (waitTimer) {
                    clearInterval(waitTimer);
                    waitTimer = null;
                }

                wasCancelled ||= requestSignal.aborted;
                const activeToolContinued = !wasCancelled && !generationFailed && toolResponse
                    ? await handleActiveToolCallFromAssistant(assistantMessage, toolResponse, requestToolUis, requestTools, activeToolDepth, chatRequest)
                    : false;
                if (!activeToolContinued) {
                    resetActiveToolResultContext();
                    activeToolHandoffPending.value = false;
                }
                if (settings.replyAssistEnabled && !toolResponse && !wasCancelled && !generationFailed
                    && assistantMessage && assistantMessage === chatHistory.value.at(-1)
                    && assistantMessage === latestReply.value) {
                    void replyAssist.generate(assistantMessage);
                }
                const needsPostGenerationTurns = !wasCancelled && !generationFailed
                    && !toolResponse
                    && ((settings.uiTemplateEnabled && generatedAssistantMessageId)
                        || memorySettings.enabled);
                const hasCompletedTurns = !activeToolContinued && needsPostGenerationTurns && chatRoundStats.value.turns > 0;

                if (hasCompletedTurns && settings.uiTemplateEnabled && generatedAssistantMessageId && !settings.uiTemplateMainModelAnalysis) {
                    nextTick(() => {
                        updateUiTemplatesFromChat({ targetMessageId: generatedAssistantMessageId });
                    });
                }

                // 记忆提取：在对话正常完成后异步提取记忆（用户取消时不触发）
                if (hasCompletedTurns && memorySettings.enabled) {
                    nextTick(startAutomaticMemoryPatrol);
                }
            }
        };

        // --- Memory Extraction ---
        let _classicBatchExtractAbort = null;
        let _classicExtractionEpoch = 0;
        let _classicBatchRescanRequested = false;
        const _classicSummaryInFlightKeys = new Set();

        const getMemoryEmbeddingModel = () => String(memorySettings.embeddingModel || '').trim();
        const getMemoryMessageText = message => {
            if (!message) return '';
            const indexes = message._sourceIndexes || [];
            const sources = indexes.length
                ? indexes.map(index => chatHistory.value[index]).filter(source => source?.role === message.role)
                : [message];
            return sources.map(source => appendMessageImageDescriptions(source,
                stripMemoryCitations(stripNextResponsePrompt(stripUiTemplateContextInjection(parseMessage(source).main)))
            )).filter(Boolean).join('\n\n');
        };

        const getClassicTurnSourceIds = (turnInfo, role) => {
            const sourceIndexes = turnInfo?.[role]?._sourceIndexes || [];
            return sourceIndexes
                .map(index => chatHistory.value[index])
                .filter(message => message?.role === role && message.id)
                .map(message => message.id);
        };

        const ensureConversationMessageIds = async () => {
            const history = Vue.toRaw(chatHistory.value);
            const snapshot = buildConversationTurnSnapshot(history);
            let changed = false;
            snapshot.turns.forEach(turnInfo => {
                turnInfo.sourceIndexes.forEach(index => {
                    const message = history[index];
                    if (message?.id || !['user', 'assistant'].includes(message?.role)) return;
                    chatHistory.value[index].id = generateUUID();
                    changed = true;
                });
            });
            if (!changed) return snapshot;
            await saveChatHistoryNow();
            return buildConversationTurnSnapshot();
        };

        const hasClassicMemoryForJob = (job) => {
            const targetIds = new Set(job.sourceAssistantIds);
            return classicMemories.value.some(memory => {
                const memoryIds = memory.sourceAssistantIds || [];
                if (targetIds.size > 0 && memoryIds.some(id => targetIds.has(id))) return true;
                return targetIds.size === 0 && Number(memory.turn) === Number(job.turn);
            });
        };

        const getPendingClassicJobs = async (snapshot, count, signal) => {
            const summarized = new Set();
            for (const memory of classicMemories.value) {
                for (const id of memory.sourceAssistantIds || []) summarized.add(id);
            }
            const jobs = [];
            const history = Vue.toRaw(chatHistory.value);
            // 相邻的总结任务会重复读取前三轮，同一批只清理一次。
            const texts = new Map();
            const read = message => {
                if (!texts.has(message)) texts.set(message, getMemoryMessageText(message));
                return texts.get(message);
            };
            await forEachHistoryMessage(snapshot.turns.slice(0, count), signal, (turn, i) => {
                if (turn.assistant._sourceIndexes.some(index => summarized.has(history[index]?.id))) return;
                const job = buildClassicSummaryJob(snapshot, i, read);
                if (job) jobs.push(job);
            });
            return jobs;
        };

        const buildClassicSummaryJob = (snapshot, targetIndex, read = getMemoryMessageText) => {
            const turns = snapshot.turns;
            const targetTurn = turns[targetIndex];
            if (!targetTurn || !currentCharacter.value?.uuid) return null;

            const contextTurns = turns.slice(Math.max(0, targetIndex - 3), targetIndex + 1).map(turnInfo => ({
                turn: turnInfo.turn,
                userContent: read(turnInfo.user),
                assistantContent: read(turnInfo.assistant),
                isTarget: turnInfo === targetTurn
            }));
            const targetContext = contextTurns[contextTurns.length - 1];
            if (!targetContext?.userContent || !targetContext?.assistantContent) return null;

            const sourceUserIds = getClassicTurnSourceIds(targetTurn, 'user');
            const sourceAssistantIds = getClassicTurnSourceIds(targetTurn, 'assistant');
            return {
                characterId: currentCharacter.value.uuid,
                storyScopeId: getCurrentStoryBranchScopeId(),
                epoch: _classicExtractionEpoch,
                turn: targetTurn.turn,
                contextTurns,
                sourceUserIds,
                sourceAssistantIds,
                sourceUserText: (targetTurn.user?._sourceIndexes || [])
                    .map(index => chatHistory.value[index])
                    .filter(message => message?.role === 'user')
                    .map(message => String(message.content || ''))
                    .join('\n\n') || String(targetTurn.user?.content || ''),
                sourceAssistantText: targetContext.assistantContent,
                key: getClassicMemoryKey(sourceAssistantIds, targetTurn.turn)
            };
        };

        const requestClassicMemoryCompletion = async (requestMessages, signal) => {
            const model = String(memorySettings.classicModel || '').trim();
            if (!settings.apiUrl || !settings.apiKey) throw new Error('请先配置 API 地址和 Key');
            if (!model) throw new Error('请先选择总结模型');

            const result = await requestTrackedChatCompletion({
                model, temperature: 0.2, stream: false, messages: requestMessages, signal
            }, 'summary');
            const summary = parseCot(result.content).main
                .replace(/^```(?:text|markdown)?\s*/i, '')
                .replace(/\s*```$/, '')
                .replace(/^(?:最新对话总结|总结)[:：]\s*/i, '')
                .trim();
            if (!summary) throw new Error('副模型没有返回有效总结');
            return summary.replace(/\n{3,}/g, '\n\n');
        };

        const requestClassicMemorySummary = async (job, signal) => {
            const requestMessages = [{
                role: 'system',
                content: BUILTIN_PROMPTS.buildClassicSummarySystemPrompt({
                    userName: user.name,
                    characterName: currentCharacter.value?.name
                })
            }];

            job.contextTurns.forEach(turnInfo => {
                const marker = turnInfo.isTarget
                    ? `【最新对话：唯一总结目标｜第 ${turnInfo.turn} 轮】`
                    : `【历史背景：仅供理解，不得作为总结目标｜第 ${turnInfo.turn} 轮】`;
                requestMessages.push({ role: 'user', content: `${marker}\n${turnInfo.userContent}` });
                requestMessages.push({ role: 'assistant', content: `${marker}\n${turnInfo.assistantContent}` });
            });
            requestMessages.push({
                role: 'user',
                content: BUILTIN_PROMPTS.buildClassicSummaryFinalInstruction(job.turn)
            });
            return requestClassicMemoryCompletion(requestMessages, signal);
        };

        const requestClassicSecondarySummary = async (group, signal) => {
            const ordered = [...group].sort((a, b) => Number(a.turn) - Number(b.turn));
            const startTurn = Number(ordered[0]?.turn) || 1;
            const endTurn = Number(ordered[ordered.length - 1]?.turn) || startTurn;
            const requestMessages = [{
                role: 'system',
                content: BUILTIN_PROMPTS.buildClassicSecondarySummaryPrompt({
                    userName: user.name,
                    characterName: currentCharacter.value?.name,
                    startTurn,
                    endTurn
                })
            }, {
                role: 'user',
                content: ordered.map(memory => `【第 ${memory.turn} 轮】\n${memory.summary}`).join('\n\n')
            }];
            return requestClassicMemoryCompletion(requestMessages, signal);
        };

        const getSecondaryClassicSourceMemories = (memory) => prepareClassicMemoriesForRuntime(
            Array.isArray(memory?.sourceMemories) ? memory.sourceMemories : []
        ).filter(item => !isSecondaryClassicMemory(item));

        const trimClassicMemoriesToTurn = (items, lastTurn) => items.flatMap(memory => {
            if (!isSecondaryClassicMemory(memory)) {
                return Number(memory?.turn) <= lastTurn ? [memory] : [];
            }
            const range = getClassicMemoryTurnRange(memory);
            if (range.end <= lastTurn) return [memory];
            if (range.start > lastTurn) return [];
            return getSecondaryClassicSourceMemories(memory)
                .filter(sourceMemory => Number(sourceMemory.turn) <= lastTurn);
        });

        const getEligibleClassicSecondaryGroups = (turns, totalTurns, memories = classicMemories.value) => {
            const compressionLimit = Math.max(0, Number(totalTurns) - CLASSIC_SECONDARY_KEEP_TURNS);
            if (compressionLimit < CLASSIC_SECONDARY_GROUP_SIZE) return [];
            const byTurn = new Map();
            memories.forEach(memory => {
                const turn = Number(memory?.turn);
                if (!isSecondaryClassicMemory(memory) && turn > 0 && turn <= compressionLimit) byTurn.set(turn, memory);
            });
            const groups = [];
            for (let start = 1; start + CLASSIC_SECONDARY_GROUP_SIZE - 1 <= compressionLimit; start += CLASSIC_SECONDARY_GROUP_SIZE) {
                const group = Array.from({ length: CLASSIC_SECONDARY_GROUP_SIZE }, (_, offset) => byTurn.get(start + offset));
                const summaries = group.filter(Boolean);
                if (summaries.length < 2) continue;
                // 仅跳过确认没有正文的空轮；有正文却缺总结的轮次必须先补录。
                const complete = group.every((memory, offset) => {
                    const turnInfo = turns[start + offset - 1];
                    return memory || (turnInfo && !getMemoryMessageText(turnInfo.assistant).trim());
                });
                if (complete) groups.push(summaries);
            }
            return groups;
        };

        const compressEligibleClassicMemories = async (turns, signal, interactive = false, onProgress) => {
            const groups = getEligibleClassicSecondaryGroups(turns, turns.length);
            if (!groups.length) return;
            const characterId = currentCharacter.value?.uuid;
            const storyScopeId = getCurrentStoryBranchScopeId();
            const epoch = _classicExtractionEpoch;
            const concurrency = normalizeClassicMemoryConcurrency(memorySettings.classicConcurrency);
            let completed = 0;
            let memorySourceForSave = null;
            onProgress?.(0, groups.length);
            try {
                for (let offset = 0; offset < groups.length; offset += concurrency) {
                    if (signal?.aborted || epoch !== _classicExtractionEpoch
                        || currentCharacter.value?.uuid !== characterId
                        || getCurrentStoryBranchScopeId() !== storyScopeId) break;
                    const results = await Promise.all(groups.slice(offset, offset + concurrency).map(async group => {
                        try {
                            return { group, summary: await requestClassicSecondarySummary(group, signal) };
                        } catch (error) {
                            return { group, error };
                        }
                    }));
                    if (signal?.aborted || epoch !== _classicExtractionEpoch
                        || currentCharacter.value?.uuid !== characterId
                        || getCurrentStoryBranchScopeId() !== storyScopeId) break;
                    let failed = false;
                    for (let result of results) {
                        if (result.error) {
                            if (result.error.name === 'AbortError') throw result.error;
                            if (interactive) {
                                let retryError = result.error;
                                const range = `${result.group[0].turn}-${result.group[result.group.length - 1].turn}`;
                                while (true) {
                                    const retry = await showVueConfirmModal(
                                        '基础模式补录遇到错误',
                                        `第 ${range} 轮二次压缩失败：\n${retryError.message}\n\n是否立即重试？`
                                    );
                                    if (signal?.aborted || epoch !== _classicExtractionEpoch) throw createAbortReason();
                                    if (!retry) {
                                        const abortError = new Error('用户取消了重试并中止了二次压缩');
                                        abortError.name = 'AbortError';
                                        throw abortError;
                                    }
                                    try {
                                        result = {
                                            group: result.group,
                                            summary: await requestClassicSecondarySummary(result.group, signal)
                                        };
                                        break;
                                    } catch (error) {
                                        if (error.name === 'AbortError') throw error;
                                        retryError = error;
                                    }
                                }
                            } else {
                                console.warn('Classic memory secondary compression failed:', result.error);
                                failed = true;
                                continue;
                            }
                        }
                        const { group, summary } = result;
                        const sourceIds = new Set(group.map(memory => memory.id));
                        if (!group.every(memory => classicMemories.value.some(item => item.id === memory.id))) continue;
                        const startTurn = Number(group[0].turn);
                        const endTurn = Number(group[group.length - 1].turn);
                        const sourceMemories = group.map(memory => cloneForStorage(memory));
                        const mergedMemory = markRuntimeRaw({
                            id: generateUUID(),
                            no: getNextClassicMemoryNo(classicMemories.value),
                            timestamp: Date.now(),
                            turn: endTurn,
                            turnStart: startTurn,
                            turnEnd: endTurn,
                            summary,
                            enabled: true,
                            classicMemory: true,
                            secondaryCompressed: true,
                            summaryModel: String(memorySettings.classicModel || '').trim(),
                            sourceUserIds: [...new Set(group.flatMap(memory => memory.sourceUserIds || []))],
                            sourceAssistantIds: [...new Set(group.flatMap(memory => memory.sourceAssistantIds || []))],
                            sourceMemories
                        });
                        classicMemories.value = [
                            ...classicMemories.value.filter(memory => !sourceIds.has(memory.id)),
                            mergedMemory
                        ];
                        memorySourceForSave = classicMemories.value;
                        completed++;
                        onProgress?.(completed, groups.length);
                    }
                    if (failed) break;
                }
            } finally {
                if (completed > 0) await saveClassicMemoriesNow(storyScopeId, memorySourceForSave);
            }
        };

        const restoreSecondaryClassicMemoriesForTurnCount = (totalTurns) => {
            const compressionLimit = Math.max(0, Number(totalTurns) - CLASSIC_SECONDARY_KEEP_TURNS);
            classicMemories.value = classicMemories.value.flatMap(memory => {
                if (!isSecondaryClassicMemory(memory) || getClassicMemoryTurnRange(memory).end <= compressionLimit) return [memory];
                const sourceMemories = getSecondaryClassicSourceMemories(memory);
                if (!sourceMemories.length) return [memory];
                return sourceMemories;
            });
        };

        const retryClassicMemory = async (memory) => {
            if (!memory?.id || retryingClassicMemoryId.value) return;
            if (memorySettings.mode === MEMORY_MODE_ENHANCED && !getMemoryEmbeddingModel()) {
                showToast('请先选择向量模型', 'warning');
                return;
            }
            if (isClassicBatchExtracting.value) {
                showToast('请先等待补录完成', 'warning');
                return;
            }

            const memoryId = memory.id;
            const retryEpoch = _classicExtractionEpoch;
            const retryCharacterId = currentCharacter.value?.uuid;
            const retryStoryScopeId = getCurrentStoryBranchScopeId();
            retryingClassicMemoryId.value = memoryId;
            try {
                if (isSecondaryClassicMemory(memory)) {
                    const sourceMemories = getSecondaryClassicSourceMemories(memory);
                    if (sourceMemories.length !== CLASSIC_SECONDARY_GROUP_SIZE) {
                        showToast('找不到这条二次压缩记忆的原始总结', 'warning');
                        return;
                    }
                    const summary = await requestClassicSecondarySummary(sourceMemories);
                    if (retryEpoch !== _classicExtractionEpoch || currentCharacter.value?.uuid !== retryCharacterId
                        || getCurrentStoryBranchScopeId() !== retryStoryScopeId) return;
                    const memoryIndex = classicMemories.value.findIndex(item => item.id === memoryId);
                    if (memoryIndex < 0) return;
                    classicMemories.value[memoryIndex] = markRuntimeRaw({
                        ...classicMemories.value[memoryIndex],
                        summary,
                        summaryModel: String(memorySettings.classicModel || '').trim()
                    });
                    await saveClassicMemoriesNow(retryStoryScopeId, classicMemories.value);
                    const range = getClassicMemoryTurnRange(memory);
                    showToast(`第 ${range.start}-${range.end} 轮总结已重新生成`, 'success');
                    return;
                }
                const snapshot = await ensureConversationMessageIds();
                const sourceAssistantIds = new Set((memory.sourceAssistantIds || []).filter(Boolean));
                const targetIndex = snapshot.turns.findIndex(turnInfo => {
                    if (sourceAssistantIds.size > 0) {
                        return getClassicTurnSourceIds(turnInfo, 'assistant')
                            .some(id => sourceAssistantIds.has(id));
                    }
                    return Number(turnInfo.turn) === Number(memory.displayTurn || memory.turn);
                });
                const job = buildClassicSummaryJob(snapshot, targetIndex);
                if (!job) {
                    showToast('找不到这条记忆对应的原始对话', 'warning');
                    return;
                }
                const summary = await requestClassicMemorySummary(job);
                if (retryEpoch !== _classicExtractionEpoch || currentCharacter.value?.uuid !== job.characterId || getCurrentStoryBranchScopeId() !== job.storyScopeId) return;

                const memoryIndex = classicMemories.value.findIndex(item => item.id === memoryId);
                if (memoryIndex < 0) return;
                classicMemories.value[memoryIndex] = markRuntimeRaw({
                    ...classicMemories.value[memoryIndex],
                    turn: job.turn,
                    summary,
                    summaryModel: String(memorySettings.classicModel || '').trim(),
                    sourceUserIds: job.sourceUserIds,
                    sourceAssistantIds: job.sourceAssistantIds,
                    sourceUserText: job.sourceUserText,
                    sourceAssistantText: job.sourceAssistantText
                });
                const updated = classicMemories.value[memoryIndex];
                ['embeddingQ', 'embeddingScale', 'embeddingDims', 'embeddingEncoding', 'embeddingModel', 'embeddingApiUrl']
                    .forEach(key => delete updated[key]);
                await saveClassicMemoriesNow();
                if (memorySettings.mode === MEMORY_MODE_ENHANCED) await indexSummaryMemories(snapshot, undefined, [updated]);
                showToast(`第 ${job.turn} 轮总结已重新生成`, 'success');
            } catch (error) {
                console.error('Retry classic memory failed:', error);
                showToast(`重试失败：${error.message}`, 'error');
            } finally {
                if (retryingClassicMemoryId.value === memoryId) retryingClassicMemoryId.value = '';
            }
        };

        const generateAndStoreClassicMemory = async (job, signal) => {
            if (!job || job.epoch !== _classicExtractionEpoch) return false;
            if (currentCharacter.value?.uuid !== job.characterId || getCurrentStoryBranchScopeId() !== job.storyScopeId || hasClassicMemoryForJob(job)) return false;
            const inFlightKey = `${job.epoch}:${job.key}`;
            if (_classicSummaryInFlightKeys.has(inFlightKey)) return false;

            _classicSummaryInFlightKeys.add(inFlightKey);
            try {
                const summary = await requestClassicMemorySummary(job, signal);
                if (signal?.aborted || job.epoch !== _classicExtractionEpoch) return false;
                if (currentCharacter.value?.uuid !== job.characterId || getCurrentStoryBranchScopeId() !== job.storyScopeId || hasClassicMemoryForJob(job)) return false;
                classicMemories.value.push(markRuntimeRaw({
                    id: generateUUID(),
                    no: getNextClassicMemoryNo(classicMemories.value),
                    timestamp: Date.now(),
                    turn: job.turn,
                    summary,
                    enabled: true,
                    classicMemory: true,
                    summaryModel: String(memorySettings.classicModel || '').trim(),
                    sourceUserIds: job.sourceUserIds,
                    sourceAssistantIds: job.sourceAssistantIds,
                    sourceUserText: job.sourceUserText,
                    sourceAssistantText: job.sourceAssistantText
                }));
                return true;
            } finally {
                _classicSummaryInFlightKeys.delete(inFlightKey);
            }
        };

        const requestMemoryEmbeddings = async (inputs, signal, model = getMemoryEmbeddingModel()) => {
            if (!settings.apiUrl || !settings.apiKey) throw new Error('请先配置 API 地址和 Key');
            if (!model) throw new Error('请先选择向量模型');

            const normalizedInputs = inputs.map(input => String(input || '').trim());
            if (normalizedInputs.some(input => !input)) throw new Error('嵌入内容不能为空');

            const requestStartedAt = Date.now();
            const apiUrl = settings.apiUrl;
            const apiKey = settings.apiKey;
            const data = await requestJson({
                url: buildApiEndpoint(apiUrl, 'embeddings'), apiKey, signal,
                body: { model, input: normalizedInputs.length === 1 ? normalizedInputs[0] : normalizedInputs }
            });
            recordApiUsage(getApiUsagePayload(data), {
                type: 'embedding', model, apiUrl, apiKey, isStream: false,
                durationMs: Date.now() - requestStartedAt, outputCharacters: 0
            });
            const rows = Array.isArray(data.data) ? [...data.data] : [];
            rows.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
            const vectors = rows.map(row => normalizeEmbedding(row.embedding));

            if (signal?.aborted) {
                const abortError = new Error('Aborted');
                abortError.name = 'AbortError';
                throw abortError;
            }
            if (vectors.length !== normalizedInputs.length || vectors.some(vector => vector.length === 0 || vector.length !== vectors[0].length)) {
                throw new Error('嵌入接口返回的数据不完整');
            }

            return vectors;
        };

        const hasCurrentSummaryEmbedding = (memory, model = getMemoryEmbeddingModel(), apiUrl = settings.apiUrl) =>
            memory.embeddingModel === model && memory.embeddingApiUrl === apiUrl
            && getSummaryEmbedding(memory).length > 0;

        const getSummaryEmbeddingJobs = (snapshot, sources = getSummarySources(classicMemories.value)) => {
            const model = getMemoryEmbeddingModel();
            const apiUrl = settings.apiUrl;
            const messagesById = new Map(chatHistory.value.filter(message => message.id).map(message => [message.id, message]));
            return sources.map(memory => {
                const inputs = (memory.sourceUserIds || []).map(id => messagesById.get(id))
                    .filter(message => message?.role === 'user').map(message => String(message.content || ''));
                const turn = snapshot.turns[Number(memory.turn) - 1];
                const sourceUserText = inputs.length ? inputs.join('\n\n')
                    : memory.sourceUserText || String(turn?.user?.content || '');
                return { memory, sourceUserText };
            }).filter(({ memory, sourceUserText }) =>
                !hasCurrentSummaryEmbedding(memory, model, apiUrl) || sourceUserText !== memory.sourceUserText
            );
        };

        const indexSummaryMemories = async (snapshot, signal, sources, onProgress) => {
            const model = getMemoryEmbeddingModel();
            const apiUrl = settings.apiUrl;
            const epoch = _classicExtractionEpoch;
            const scopeId = getCurrentStoryBranchScopeId();
            const isCurrent = () => !signal?.aborted && epoch === _classicExtractionEpoch
                && scopeId === getCurrentStoryBranchScopeId()
                && memorySettings.mode === MEMORY_MODE_ENHANCED;
            const jobs = getSummaryEmbeddingJobs(snapshot, sources);
            if (!jobs.length) return;
            if (!model) throw new Error('请先选择向量模型');
            onProgress?.(0, jobs.length);
            let completed = 0;
            for (let offset = 0; offset < jobs.length; offset += SUMMARY_EMBEDDING_BATCH_SIZE) {
                if (!isCurrent()) return;
                const batch = jobs.slice(offset, offset + SUMMARY_EMBEDDING_BATCH_SIZE);
                if (batch.some(job => !job.sourceUserText.trim())) {
                    throw new Error('部分总结找不到用户原输入，无法生成坐标，请重新补录对应对话');
                }
                const vectors = await requestMemoryEmbeddings(batch.map(job => buildSummaryEmbeddingText({
                    ...job.memory, sourceUserText: job.sourceUserText
                })), signal, model);
                if (!isCurrent()) return;
                const packed = vectors.map(quantizeEmbeddingForStorage);
                if (packed.some(value => !value)) throw new Error('嵌入接口返回了无效坐标');
                const currentSources = new Set(getSummarySources(classicMemories.value));
                batch.forEach((job, index) => {
                    if (!currentSources.has(job.memory)) return;
                    Object.assign(job.memory, packed[index], {
                        embeddingModel: model,
                        embeddingApiUrl: apiUrl,
                        sourceUserText: job.sourceUserText
                    });
                    completed++;
                });
                classicMemories.value = [...classicMemories.value];
                await saveClassicMemoriesNow(scopeId, classicMemories.value);
                if (isCurrent()) onProgress?.(completed, jobs.length);
            }
        };

        const selectEnhancedMemories = async signal => {
            const sources = getSummarySources(classicMemories.value).filter(memory => hasCurrentSummaryEmbedding(memory));
            if (!sources.length) return [];
            const latestUser = chatHistory.value.findLast(message => message.role === 'user');
            const query = String(latestUser?.content || '').trim();
            if (!query) return [];
            const epoch = _classicExtractionEpoch;
            const scopeId = getCurrentStoryBranchScopeId();
            const isCurrent = () => !signal?.aborted && epoch === _classicExtractionEpoch
                && scopeId === getCurrentStoryBranchScopeId() && memorySettings.enabled
                && memorySettings.mode === MEMORY_MODE_ENHANCED;
            try {
                const [queryVector] = await requestMemoryEmbeddings([query], signal);
                if (!isCurrent()) return [];
                const selected = [];
                let sliceStart = performance.now();
                for (let index = 0; index < sources.length; index++) {
                    const memory = sources[index];
                    const score = cosineSimilarity(queryVector, getSummaryEmbedding(memory));
                    if (score >= SUMMARY_RECALL_MIN_SIMILARITY) selected.push({ ...memory, score });
                    if (index % 256 === 255 && performance.now() - sliceStart >= 6) {
                        await yieldToUi();
                        if (!isCurrent()) return [];
                        sliceStart = performance.now();
                    }
                }
                return selected.sort((a, b) => b.score - a.score || a.turn - b.turn)
                    .slice(0, SUMMARY_RECALL_LIMIT).sort((a, b) => a.turn - b.turn);
            } catch (error) {
                if (signal?.aborted || error.name === 'AbortError') throw error;
                if (isCurrent()) {
                    console.warn('[增强记忆] 召回失败：', error.message);
                    showToast('记忆召回失败，本次仍使用总结上下文', 'warning');
                }
                return [];
            }
        };

        const extractKeywordToolTerms = (query) => {
            const cleanQuery = trimMemoryText(query, 300);
            if (!cleanQuery) return [];
            const parts = cleanQuery
                .split(/[\s,，、;；|｜/\\]+/u)
                .map(term => term.trim())
                .filter(Boolean);
            return Array.from(new Set([cleanQuery, ...parts]))
                .filter(term => term.length > 0)
                .slice(0, 12);
        };

        const getKeywordToolMessageText = (message) => {
            if (!message || typeof message.content !== 'string') return '';
            const parsedData = parseCot(getHistoryContent(message));
            const cleanMain = stripUiTemplateContextInjection(parsedData.main || '');
            return trimMemoryText(stripMemoryCitations(stripDisabledImageGenContext(stripNextResponsePrompt(stripUiTemplateUpdateBlock(cleanMain)))), 5000);
        };

        const buildKeywordToolSnippet = (text, matchedTerms) => {
            const source = String(text || '').trim();
            if (source.length <= 1400) return source;
            const lowerSource = source.toLowerCase();
            const firstIndex = matchedTerms
                .map(term => lowerSource.indexOf(String(term || '').toLowerCase()))
                .filter(index => index >= 0)
                .sort((a, b) => a - b)[0] ?? 0;
            const start = Math.max(0, firstIndex - 420);
            const end = Math.min(source.length, firstIndex + 900);
            return `${start > 0 ? '...' : ''}${source.slice(start, end).trim()}${end < source.length ? '...' : ''}`;
        };

        const searchDialogueByKeywordForTool = async (query, limit, options = {}) => {
            const terms = extractKeywordToolTerms(query);
            if (terms.length === 0) return [];
            const lowerTerms = terms.map(term => term.toLowerCase());
            const snapshot = buildConversationTurnSnapshot();
            const { messages } = snapshot;
            const turnByMessageIndex = new Map();
            snapshot.turns.forEach(turnInfo => {
                turnInfo.messageIndexes.forEach(messageIndex => {
                    turnByMessageIndex.set(messageIndex, turnInfo.turn);
                });
            });

            const count = Math.trunc(Math.max(ACTIVE_TOOL_MIN_RESULT_COUNT,
                Math.min(ACTIVE_TOOL_MAX_RESULT_COUNT, Number(limit) || ACTIVE_TOOL_DEFAULT_RESULT_COUNT)));
            const scored = [];
            let perfect = 0;
            // 同分优先最近的楼层。已经找到足量满分结果后，更早的记录无需再读。
            await forEachHistoryMessage(messages.slice().reverse(), options.signal, (message, offset) => {
                if (message.role === 'system' || (options.excludeMessageId && message.id === options.excludeMessageId)) return;
                const text = getKeywordToolMessageText(message);
                if (!text || isRoleMemoryContextContent(text)) return;

                const lowerText = text.toLowerCase();
                const matchedTerms = terms.filter((term, index) => lowerText.includes(lowerTerms[index]));
                if (!matchedTerms.length) return;
                const score = (matchedTerms[0] === terms[0] ? 100 : 0) + matchedTerms.length;
                scored.push({ score, matchedTerms, messageIndex: messages.length - 1 - offset });
                if (matchedTerms.length === terms.length && ++perfect === count) return false;
            });

            return scored
                .sort((a, b) => b.score - a.score || b.messageIndex - a.messageIndex)
                .slice(0, count)
                .sort((a, b) => a.messageIndex - b.messageIndex)
                .map(({ score, matchedTerms, messageIndex }) => {
                    const message = messages[messageIndex];
                    const text = getKeywordToolMessageText(message);
                    const roleLabel = message.role === 'user' ? '用户' : '角色卡';
                    const speaker = message.name || (message.role === 'user' ? user.name : currentCharacter.value?.name) || roleLabel;
                    return {
                        turn: turnByMessageIndex.get(messageIndex) || getConversationTurnAtIndexFromSnapshot(snapshot, messageIndex) || '?',
                        role: message.role,
                        speaker,
                        matchedTerms,
                        score,
                        messageIndex,
                        dialogueText: `${roleLabel}：${buildKeywordToolSnippet(text, matchedTerms)}`
                    };
                });
        };

        const getTavilyErrorDetailText = (detail) => {
            if (detail === null || detail === undefined) return '';
            if (typeof detail === 'string') return detail.trim();
            if (typeof detail === 'number' || typeof detail === 'boolean') return String(detail);
            if (Array.isArray(detail)) {
                return detail
                    .map(item => getTavilyErrorDetailText(item))
                    .filter(Boolean)
                    .join('；');
            }
            if (typeof detail === 'object') {
                const directKeys = ['msg', 'message', 'error_message', 'error', 'detail', 'reason', 'description'];
                for (const key of directKeys) {
                    const text = getTavilyErrorDetailText(detail[key]);
                    if (text) return text;
                }
                return stringifyErrorDetail(detail).trim();
            }
            return String(detail).trim();
        };

        const buildTavilyErrorMessage = (response, data) => {
            const detail = data?.detail ?? data?.message ?? data?.error ?? data?.error_message;
            const message = getTavilyErrorDetailText(detail);
            if (response.status === 401) return 'Tavily API Key 无效，请检查工具设置里的 API Key。';
            if (response.status === 429) return 'Tavily 请求太频繁或额度不足，请稍后再试。';
            if (response.status === 432 || response.status === 433) return message || 'Tavily 账户额度或权限不足。';
            return message || `Tavily 搜索失败：HTTP ${response.status}`;
        };

        const requestTavily = async (endpoint, apiKey, body, signal) => {
            const response = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(body),
                signal
            });
            const data = await response.json().catch(() => ({}));
            return { response, data };
        };

        const normalizeTavilyExtractUrl = (value) => {
            let text = String(value || '').trim().replace(/[，。；、）)\].,;]+$/g, '');
            if (!text) return '';
            if (/^www\./i.test(text)) text = `https://${text}`;
            try {
                const url = new URL(text);
                if (!['http:', 'https:'].includes(url.protocol)) return '';
                return url.href;
            } catch (err) {
                return '';
            }
        };

        const extractWebUrlsFromToolQuery = (query) => {
            const matches = String(query || '').match(/https?:\/\/[^\s<>"'，。；、）)\]]+|www\.[^\s<>"'，。；、）)\]]+/gi) || [];
            const urls = matches
                .map(normalizeTavilyExtractUrl)
                .filter(Boolean);
            return [...new Set(urls)].slice(0, ACTIVE_TOOL_TAVILY_EXTRACT_MAX_URLS);
        };

        const getWebTitleFromUrl = (url) => {
            try {
                return new URL(url).hostname || url;
            } catch (err) {
                return url || '网页';
            }
        };

        const extractWebPagesByTavilyForTool = async (urls, tool, signal) => {
            const apiKey = String(tool?.tavilyApiKey || '').trim();
            if (!apiKey) {
                throw new Error('请先在工具设置里填写 Tavily API Key。');
            }

            const body = {
                urls: urls.length === 1 ? urls[0] : urls,
                extract_depth: ACTIVE_TOOL_TAVILY_SEARCH_DEPTH,
                format: 'markdown',
                include_favicon: true,
                timeout: 30
            };

            const { response, data } = await requestTavily(ACTIVE_TOOL_TAVILY_EXTRACT_ENDPOINT, apiKey, body, signal);
            if (!response.ok) {
                throw new Error(buildTavilyErrorMessage(response, data).replace('搜索失败', '网页读取失败'));
            }

            const results = (Array.isArray(data.results) ? data.results : [])
                .map((item, index) => {
                    const url = String(item?.url || urls[index] || '').trim();
                    return {
                        index: index + 1,
                        title: String(item?.title || getWebTitleFromUrl(url)).trim(),
                        url,
                        content: trimMemoryText(item?.raw_content || item?.content || '', 6000),
                        favicon: item?.favicon || '',
                        sourceType: 'extract'
                    };
                })
                .filter(item => item.url || item.content);
            results.tavilyMode = 'extract';
            results.tavilyResponseTime = data.response_time || '';
            results.tavilyFailedResults = Array.isArray(data.failed_results)
                ? data.failed_results.map(item => ({
                    url: String(item?.url || '').trim(),
                    error: getTavilyErrorDetailText(item?.error ?? item?.message ?? item?.detail)
                }))
                : [];
            return results;
        };

        const searchWebByTavilyForTool = async (query, tool, signal) => {
            const cleanQuery = trimMemoryText(query, 800);
            if (!cleanQuery) return [];
            const extractUrls = extractWebUrlsFromToolQuery(cleanQuery);
            if (extractUrls.length > 0) {
                return extractWebPagesByTavilyForTool(extractUrls, tool, signal);
            }

            const apiKey = String(tool?.tavilyApiKey || '').trim();
            if (!apiKey) {
                throw new Error('请先在工具设置里填写 Tavily API Key。');
            }

            const maxResults = Math.max(ACTIVE_TOOL_MIN_RESULT_COUNT, Math.min(ACTIVE_TOOL_MAX_RESULT_COUNT, Number(tool?.resultCount) || ACTIVE_TOOL_DEFAULT_RESULT_COUNT));
            const body = {
                query: cleanQuery,
                search_depth: ACTIVE_TOOL_TAVILY_SEARCH_DEPTH,
                max_results: maxResults,
                topic: 'general',
                include_favicon: true
            };

            const { response, data } = await requestTavily(ACTIVE_TOOL_TAVILY_ENDPOINT, apiKey, body, signal);
            if (!response.ok) {
                throw new Error(buildTavilyErrorMessage(response, data));
            }

            const results = (Array.isArray(data.results) ? data.results : [])
                .slice(0, maxResults)
                .map((item, index) => ({
                    index: index + 1,
                    title: String(item?.title || '未命名网页').trim(),
                    url: String(item?.url || '').trim(),
                    content: trimMemoryText(item?.content || '', 1800),
                    score: Number(item?.score),
                    publishedDate: item?.published_date || item?.publishedDate || '',
                    favicon: item?.favicon || '',
                    sourceType: 'search'
                }));
            results.tavilyMode = 'search';
            results.tavilyResponseTime = data.response_time || '';
            return results;
        };

        const resetActiveToolResultContext = () => {
            activeToolMessages.length = 0;
        };

        const appendActiveToolResult = (callId, payload) => {
            activeToolMessages.push({ role: 'tool', tool_call_id: callId, content: JSON.stringify(payload) });
        };

        const getRandomToolRangeSize = (min, max) => {
            const size = max - min + 1;
            if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max || !Number.isSafeInteger(size)) {
                throw new Error('min 和 max 必须为安全整数，min 不大于 max，范围内整数个数不能超过 9007199254740991');
            }
            return size;
        };

        const generateRandomResultForTool = ({ min, max, choices }) => {
            const size = choices ? choices.length : getRandomToolRangeSize(min, max);
            // 丢弃不能均分到范围内的尾部，避免取余后某些数字更容易出现。
            const sampleSpace = 2 ** 53;
            const limit = sampleSpace - (sampleSpace % size);
            const words = new Uint32Array(2);
            let sample;
            do {
                crypto.getRandomValues(words);
                sample = (words[0] & 0x1fffff) * 2 ** 32 + words[1];
            } while (sample >= limit);
            return choices
                ? { choices, value: choices[sample % size] }
                : { min, max, value: min + sample % size };
        };

        const parseNativeActiveToolCall = (call, tools) => {
            const tool = tools.find(item => item.callName === call.function.name);
            const parsed = { tool, callLabel: call.function.name, query: '', reason: '', raw: call.function.arguments };
            try {
                if (!tool) throw new Error('该工具未开启或不存在');
                const args = JSON.parse(call.function.arguments);
                if (!args || typeof args !== 'object' || Array.isArray(args)
                    || (args.reason !== undefined && typeof args.reason !== 'string')) {
                    throw new Error('工具参数必须为 JSON 对象，reason 为可选字符串');
                }
                if (tool.type === ACTIVE_TOOL_RANDOM_TYPE) {
                    if (Object.keys(args).some(key => !['min', 'max', 'choices', 'reason'].includes(key))) {
                        throw new Error('随机生成仅接受 min、max 或 choices，以及可选的 reason');
                    }
                    if (args.choices !== undefined) {
                        if (args.min !== undefined || args.max !== undefined) {
                            throw new Error('choices 与 min、max 只能选择一种方式');
                        }
                        if (!Array.isArray(args.choices) || !args.choices.length
                            || args.choices.some(item => typeof item !== 'string' || !item.trim())) {
                            throw new Error('choices 必须是至少包含一个非空名称的数组');
                        }
                        parsed.choices = [...new Set(args.choices.map(item => item.trim()))];
                        parsed.query = parsed.choices.join('、');
                    } else {
                        getRandomToolRangeSize(args.min, args.max);
                        Object.assign(parsed, { min: args.min, max: args.max, query: `${args.min} ～ ${args.max}` });
                    }
                    parsed.reason = (args.reason || '').trim();
                } else {
                    if (Object.keys(args).some(key => !['query', 'reason'].includes(key))
                        || typeof args.query !== 'string' || !args.query.trim()) {
                        throw new Error('检索工具仅接受非空 query 字符串和可选的 reason');
                    }
                    Object.assign(parsed, { query: args.query.trim(), reason: (args.reason || '').trim() });
                }
            } catch (error) {
                parsed.error = error instanceof SyntaxError ? '工具参数不是完整有效的 JSON 对象' : error.message;
            }
            return parsed;
        };

        const syncNativeActiveToolUis = (message, calls, requestUis, tools, complete = false) => {
            if (!Array.isArray(message.toolCalls)) message.toolCalls = [];
            calls.forEach((call, position) => {
                const key = call.index ?? position;
                const parsed = parseNativeActiveToolCall(call, tools);
                let ui = requestUis.get(key);
                if (!ui) {
                    ui = reactive(createActiveToolUi(parsed, 'receiving'));
                    requestUis.set(key, ui);
                    message.toolCalls.push(ui);
                }
                Object.assign(ui, {
                    toolId: parsed.tool?.id || '',
                    toolType: parsed.tool?.type || '',
                    name: parsed.tool?.name || call.function.name || '工具调用',
                    callName: call.function.name,
                    baseCallName: call.function.name,
                    query: parsed.query || (complete ? '无有效参数' : '正在接收工具参数…'),
                    raw: parsed.raw,
                    reason: parsed.reason,
                    status: complete ? 'queued' : 'receiving'
                });
            });
        };

        const cleanActiveToolCallReason = (value) => String(value || '').trim();

        const createActiveToolUi = (toolCall, initialStatus = 'queued') => ({
            id: generateUUID(),
            toolId: toolCall.tool?.id || '',
            toolType: toolCall.tool?.type || '',
            name: toolCall.tool?.name || '工具调用',
            callName: toolCall.callLabel || toolCall.tool?.callName || '',
            baseCallName: toolCall.tool?.callName || toolCall.callLabel || '',
            query: toolCall.query || '',
            raw: toolCall.raw,
            reason: cleanActiveToolCallReason(toolCall.reason),
            status: initialStatus,
            isOpen: false,
            reasoning: '',
            isReasoningOpen: false,
            resultCount: 0,
            resultText: '',
            error: ''
        });

        const getActiveToolUiGroupKey = (toolCall) => {
            const baseCallName = normalizeActiveToolBaseCallName(
                toolCall?.baseCallName
                || toolCall?.callName
                || ''
            );
            if (toolCall?.toolType === ACTIVE_TOOL_WEB_TYPE || baseCallName === 'tool_web') {
                return ACTIVE_TOOL_WEB_TYPE;
            }
            if (toolCall?.toolType === ACTIVE_TOOL_KEYWORD_TYPE || baseCallName === 'tool_grep') {
                return ACTIVE_TOOL_KEYWORD_TYPE;
            }
            if (toolCall?.toolType === ACTIVE_TOOL_RANDOM_TYPE || baseCallName === 'tool_random') {
                return ACTIVE_TOOL_RANDOM_TYPE;
            }
            return '';
        };

        const getToolCallDisplayName = (toolCall) => {
            const groupKey = getActiveToolUiGroupKey(toolCall);
            if (groupKey === ACTIVE_TOOL_WEB_TYPE) return 'Tavily 联网搜索';
            if (groupKey === ACTIVE_TOOL_KEYWORD_TYPE) return '关键词检索';
            if (groupKey === ACTIVE_TOOL_RANDOM_TYPE) return '随机生成';
            return toolCall?.name || '工具调用';
        };

        const getToolCallModeText = (toolCall) => {
            const groupKey = getActiveToolUiGroupKey(toolCall);
            const query = String(toolCall?.query || '');

            if (groupKey === ACTIVE_TOOL_WEB_TYPE) {
                const hasUrl = extractWebUrlsFromToolQuery(query).length > 0;
                return hasUrl ? '读取网页' : '联网搜索';
            }

            if (groupKey === ACTIVE_TOOL_KEYWORD_TYPE) {
                return '关键词检索';
            }
            if (groupKey === ACTIVE_TOOL_RANDOM_TYPE) return '随机生成';
            return '工具调用';
        };

        const TOOL_CALL_RUNNING_STATUSES = ['running', 'receiving', 'queued'];
        const getToolCallEffectiveStatus = (toolCall) => (
            toolCall?.status === 'continuing' ? 'done' : (toolCall?.status || 'queued')
        );

        const getCurrentThinkingToolCall = (message) => {
            const toolCalls = Array.isArray(message?.toolCalls) ? message.toolCalls : [];
            const runningToolCall = toolCalls.find(toolCall => TOOL_CALL_RUNNING_STATUSES.includes(getToolCallEffectiveStatus(toolCall)));
            if (runningToolCall) return runningToolCall;
            if (
                activeToolContinuationMessageId.value === message?.id
                && !activeToolContinuationHasResponse.value
                && (isGenerating.value || activeToolContinuationPending.value)
            ) {
                return toolCalls.find(toolCall => toolCall?.id === activeToolContinuationToolCallId.value) || null;
            }
            return null;
        };

        const getAssistantReasoningText = message => {
            const parts = new Set();
            const add = item => {
                const text = String(item?.reasoning || '').trim();
                if (text) parts.add(text);
            };
            add(message);
            if (Array.isArray(message?.toolCalls)) message.toolCalls.forEach(add);
            return [...parts].join('\n\n');
        };

        const hasThinkingOrTools = (message) => {
            if (!message) return false;
            return !!(
                String(message.reasoning || '').trim()
                || (Array.isArray(message.toolCalls) && message.toolCalls.length > 0)
                || parseMessage(message).cot
            );
        };

        const isMessageThinkingOrRunning = (message) => {
            const isLast = chatHistory.value[chatHistory.value.length - 1] === message;
            if (isLast && isThinking.value) return true;
            if (getCurrentThinkingToolCall(message)) return true;
            const cotInfo = parseMessage(message);
            if (isLast && isGenerating.value && cotInfo.cot && !cotInfo.isFinished) {
                return true;
            }
            return false;
        };

        const isThinkingSummaryOpen = (message) => {
            if (message?.isSummaryOpen !== undefined) return message.isSummaryOpen !== false;
            return isMessageThinkingOrRunning(message);
        };

        const toggleThinkingSummary = (message) => {
            if (!message) return;
            message.isSummaryOpen = !isThinkingSummaryOpen(message);
            scheduleChatHistorySave();
        };

        const markThinkingSummaryDetailOpened = (message, event) => {
            if (!event.target.open || message.hasOpenedSummaryDetail) return;
            message.hasOpenedSummaryDetail = true;
            if (message.isSummaryOpen === undefined && isMessageThinkingOrRunning(message)) {
                message.isSummaryOpen = true;
            }
            scheduleChatHistorySave();
        };

        const getToolCallStepText = (toolCall) => {
            const modeText = getToolCallModeText(toolCall);
            return `${modeText}: ${toolCall.query}`;
        };

        const getTimelineCharCount = (text) => Array.from(String(text || '')).length;

        const getTimelineSteps = (message) => {
            const steps = [];
            const isLastMessage = chatHistory.value[chatHistory.value.length - 1] === message;
            const isGeneratingMessage = isLastMessage && isGenerating.value;
            const cotInfo = parseMessage(message);

            // 1. 初始原生思考
            const reasoningText = getAssistantReasoningText(message);
            if (reasoningText) {
                steps.push({
                    id: 'init-reasoning',
                    type: 'thinking',
                    text: reasoningText,
                    title: '原生思考',
                    charCount: getTimelineCharCount(reasoningText),
                    isLive: isLastMessage && isThinking.value
                });
            }

            // 2. 工具调用列表
            if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
                message.toolCalls.forEach((toolCall, idx) => {
                    const status = getToolCallEffectiveStatus(toolCall);
                    const reason = cleanActiveToolCallReason(toolCall?.reason);
                    if (reason) {
                        steps.push({
                            id: `tool-reason-${toolCall.id || idx}`,
                            type: 'thinking',
                            text: reason,
                            title: reason,
                            isReason: true
                        });
                    }
                    steps.push({
                        id: `tool-call-${toolCall.id || idx}`,
                        type: 'tool',
                        toolCall: toolCall,
                        title: getToolCallDisplayName(toolCall),
                        text: getToolCallStepText(toolCall),
                        status
                    });
                });
            }

            // 3. 分析过程 (CoT)
            const cotText = String(cotInfo.rawCot || '').trim();
            if (cotText) {
                steps.push({
                    id: 'cot-reasoning',
                    type: 'thinking',
                    text: cotText,
                    title: '分析过程',
                    charCount: getTimelineCharCount(cotText),
                    isLive: isGeneratingMessage && !cotInfo.isFinished
                });
            }

            return steps;
        };

        const handleActiveToolCallFromAssistant = async (assistantMessage, response, requestUis, requestTools, activeToolDepth, chatRequest) => {
            const toolAbort = new AbortController();
            activeToolQueueAbortController = toolAbort;
            activeToolQueueRunning.value = true;
            activeToolHandoffPending.value = false;
            const toolUis = [...requestUis.values()];
            try {
                if (activeToolDepth >= ACTIVE_TOOL_MAX_AUTO_CONTINUE) throw new Error('已达到本轮工具调用次数上限');
                activeToolMessages.push(response.assistantMessage);
                // 即使接口一次返回多个调用，也逐一配对结果；并发执行，按原始调用顺序追加。
                const records = await Promise.all(response.toolCalls.map(async (call, position) => {
                    const toolUi = requestUis.get(call.index ?? position);
                    const toolCall = parseNativeActiveToolCall(call, requestTools);
                    let payload;
                    try {
                        if (toolAbort.signal.aborted) throw createAbortReason();
                        if (position >= 5) throw new Error('单次最多执行 5 项工具调用');
                        if (toolCall.error) throw new Error(toolCall.error);
                        if (!getEnabledActiveTools().some(tool => tool.callName === call.function.name)) throw new Error('该工具已关闭');
                        toolUi.status = 'running';
                        const isRandom = toolCall.tool.type === ACTIVE_TOOL_RANDOM_TYPE;
                        const results = isRandom
                            ? [generateRandomResultForTool(toolCall)]
                            : isWebActiveTool(toolCall.tool)
                                ? await searchWebByTavilyForTool(toolCall.query, toolCall.tool, toolAbort.signal)
                                : await searchDialogueByKeywordForTool(toolCall.query, toolCall.tool.resultCount, { excludeMessageId: assistantMessage.id, signal: toolAbort.signal });
                        if (toolAbort.signal.aborted) throw createAbortReason();
                        payload = {
                            status: results.length ? 'ok' : 'empty',
                            query: toolCall.query,
                            results,
                            ...(isRandom ? { operation: 'random' } : {}),
                            ...(results.tavilyMode ? { operation: results.tavilyMode } : {}),
                            ...(results.tavilyFailedResults?.length ? { failed_sources: results.tavilyFailedResults } : {})
                        };
                        toolUi.status = 'done';
                        toolUi.resultCount = results.length;
                    } catch (error) {
                        if (error.name === 'AbortError') throw error;
                        payload = { status: 'error', query: toolCall.query, error: error.message || '工具执行失败' };
                        toolUi.status = 'error';
                        toolUi.error = payload.error;
                    }
                    toolUi.resultText = JSON.stringify(payload, null, 2);
                    console.info('[工具调用]', { 工具: call.function.name, 状态: payload.status, 条数: toolUi.resultCount, ...(payload.error ? { 错误: payload.error } : {}) });
                    return { callId: call.id, payload };
                }));
                if (toolAbort.signal.aborted) throw createAbortReason();
                records.forEach(record => appendActiveToolResult(record.callId, record.payload));
                const continuationToolUi = toolUis[toolUis.length - 1];
                if (continuationToolUi.status !== 'error') continuationToolUi.status = 'continuing';
                activeToolQueueRunning.value = false;
                activeToolContinuationPending.value = true;
                await saveChatHistoryNow();
                if (toolAbort.signal.aborted) throw createAbortReason();
                await generateResponse(Date.now(), {
                    chatRequest,
                    activeToolDepth: activeToolDepth + 1,
                    continueAssistantMessageId: assistantMessage.id,
                    continuationToolCallId: continuationToolUi.id
                });
                if (continuationToolUi.status === 'continuing') continuationToolUi.status = 'done';
                return true;
            } catch (error) {
                if (error.name === 'AbortError') {
                    markActiveToolInlineWorkCancelled();
                } else {
                    toolUis.filter(ui => TOOL_CALL_RUNNING_STATUSES.includes(ui.status)).forEach(ui => {
                        ui.status = 'error';
                        ui.error = error.message || '工具处理失败';
                    });
                    appendAssistantResponseError(assistantMessage, error.message || '工具处理失败');
                }
                return false;
            } finally {
                if (activeToolQueueAbortController === toolAbort) activeToolQueueAbortController = null;
                activeToolHandoffPending.value = false;
                activeToolQueueRunning.value = false;
                activeToolContinuationPending.value = false;
                await saveChatHistoryNow();
            }
        };

        const waitForMemoryConversationIdle = (signal) => new Promise(resolve => {
            if (!isConversationBusy.value || signal?.aborted) {
                resolve();
                return;
            }
            let stopWatching = () => { };
            const finish = () => {
                stopWatching();
                signal?.removeEventListener('abort', finish);
                resolve();
            };
            stopWatching = watch(isConversationBusy, busy => {
                if (!busy) finish();
            });
            signal?.addEventListener('abort', finish, { once: true });
        });

        const abortClassicBatchExtraction = () => {
            _classicExtractionEpoch++;
            if (_classicBatchExtractAbort) _classicBatchExtractAbort.abort();
            _classicBatchExtractAbort = null;
            _classicBatchRescanRequested = false;
            isClassicBatchExtracting.value = false;
            if (memoryBackfillProgress.value.status === 'running') {
                memoryBackfillProgress.value.status = 'stopped';
                memoryBackfillProgress.value.message = '已停止补录，已完成的记忆已保留。';
            }
        };

        const abortConversationBackgroundWork = () => {
            replyAssist.cancelAll();
            abortUiTemplateUpdate();
            abortClassicBatchExtraction();
        };

        const startClassicBatchMemoryExtraction = async (options = {}) => {
            const { manual = true } = options;
            if (isClassicBatchExtracting.value) return;
            memoryBackfillProgress.value = { status: 'running', message: '正在检查待补录记忆…', phase: '', stages: [] };
            const progress = memoryBackfillProgress.value;
            if (!currentCharacter.value || chatHistory.value.length === 0) {
                progress.status = 'done';
                progress.message = '当前没有可补录的对话。';
                return;
            }
            if (memorySettings.mode === MEMORY_MODE_ENHANCED && !getMemoryEmbeddingModel()) {
                progress.status = 'error';
                progress.message = '请先在记忆系统设置中选择向量模型。';
                return;
            }
            if (!String(memorySettings.classicModel || '').trim()) {
                progress.status = 'error';
                progress.message = '请先在记忆系统设置中选择总结模型。';
                return;
            }

            const batchController = new AbortController();
            _classicBatchExtractAbort = batchController;
            _classicBatchRescanRequested = false;
            isClassicBatchExtracting.value = true;
            progress.stages = [
                { key: 'summary', title: '逐轮总结', unit: '轮' },
                { key: 'vector', title: '向量记忆', unit: '条' },
                { key: 'secondary', title: '二次压缩', unit: '组' }
            ].map(stage => ({ ...stage, current: 0, total: 0, elapsedMs: 0 }));
            const stageProgress = key => {
                const stage = progress.stages.find(item => item.key === key);
                const previous = stage.current;
                const previousElapsed = stage.elapsedMs;
                const startedAt = Date.now();
                return (current, total) => {
                    if (!total || _classicBatchExtractAbort !== batchController || batchController.signal.aborted) return;
                    progress.phase = key;
                    progress.message = '';
                    stage.current = previous + current;
                    stage.total = previous + total;
                    stage.elapsedMs = previousElapsed + Date.now() - startedAt;
                };
            };

            try {
                while (_classicBatchExtractAbort === batchController && !batchController.signal.aborted) {
                    _classicBatchRescanRequested = false;
                    const snapshot = await ensureConversationMessageIds();
                    if (_classicBatchExtractAbort !== batchController || batchController.signal.aborted) return;
                    const safeTurnCount = isConversationBusy.value
                        ? Math.max(0, snapshot.turns.length - 1)
                        : snapshot.turns.length;
                    const jobs = await getPendingClassicJobs(snapshot, safeTurnCount, batchController.signal);
                    const remaining = {
                        summary: jobs.length,
                        vector: memorySettings.mode === MEMORY_MODE_ENHANCED
                            ? getSummaryEmbeddingJobs(snapshot).length + jobs.length : 0,
                        secondary: getEligibleClassicSecondaryGroups(snapshot.turns, safeTurnCount, [...classicMemories.value, ...jobs]).length
                    };
                    progress.stages.forEach(stage => { stage.total = stage.current + remaining[stage.key]; });
                    const reportSummary = stageProgress('summary');
                    let summarized = 0;
                    reportSummary(0, jobs.length);

                    const runClassicJob = async job => {
                        try {
                            const added = await generateAndStoreClassicMemory(job, batchController.signal);
                            if (added || hasClassicMemoryForJob(job)) reportSummary(++summarized, jobs.length);
                            return { job, added };
                        } catch (error) {
                            return { job, error };
                        }
                    };
                    const concurrency = normalizeClassicMemoryConcurrency(memorySettings.classicConcurrency);
                    for (let offset = 0; offset < jobs.length; offset += concurrency) {
                        if (_classicBatchExtractAbort !== batchController || batchController.signal.aborted) break;
                        const group = jobs.slice(offset, offset + concurrency);
                        const results = await Promise.all(group.map(runClassicJob));
                        if (_classicBatchExtractAbort !== batchController || batchController.signal.aborted) break;

                        if (results.some(result => result.added)) await saveClassicMemoriesNow();
                        for (const failed of results.filter(result => result.error)) {
                            if (!manual) throw failed.error;
                            let retryError = failed.error;
                            while (true) {
                                if (retryError.name === 'AbortError') throw retryError;
                                const retry = await showVueConfirmModal(
                                    '基础模式补录遇到错误',
                                    `第 ${failed.job.turn} 轮生成失败：\n${retryError.message}\n\n是否立即重试？`
                                );
                                if (_classicBatchExtractAbort !== batchController || batchController.signal.aborted) return;
                                if (!retry) throw retryError;
                                const retryResult = await runClassicJob(failed.job);
                                if (!retryResult.error) {
                                    if (retryResult.added) {
                                        await saveClassicMemoriesNow();
                                    }
                                    break;
                                }
                                retryError = retryResult.error;
                            }
                        }
                    }

                    if (isConversationBusy.value) {
                        progress.message = '等待当前回复结束后继续补录。';
                        await waitForMemoryConversationIdle(batchController.signal);
                        continue;
                    }
                    const currentTurnCount = chatRoundStats.value.turns;
                    if (jobs.length > 0 || _classicBatchRescanRequested || currentTurnCount !== safeTurnCount) continue;
                    if (memorySettings.mode === MEMORY_MODE_ENHANCED) {
                        await indexSummaryMemories(snapshot, batchController.signal, undefined,
                            stageProgress('vector'));
                    }
                    if (_classicBatchExtractAbort !== batchController || batchController.signal.aborted) break;
                    await compressEligibleClassicMemories(
                        snapshot.turns,
                        batchController.signal,
                        manual,
                        stageProgress('secondary')
                    );
                    if (_classicBatchExtractAbort !== batchController || batchController.signal.aborted) break;
                    if (isConversationBusy.value) {
                        progress.message = '等待当前回复结束后继续补录。';
                        await waitForMemoryConversationIdle(batchController.signal);
                        continue;
                    }
                    if (_classicBatchRescanRequested || chatRoundStats.value.turns !== currentTurnCount) continue;
                    break;
                }

                if (_classicBatchExtractAbort === batchController) {
                    const incomplete = progress.stages.some(stage => stage.current < stage.total);
                    progress.status = incomplete ? 'error' : 'done';
                    progress.message = incomplete ? '部分任务未完成，已完成的记忆已保留，可再次补录。'
                        : progress.stages.some(stage => stage.total > 0) ? '' : '当前没有需要补录的记忆。';
                }
            } catch (error) {
                if (_classicBatchExtractAbort !== batchController) return;
                progress.status = error.name === 'AbortError' ? 'stopped' : 'error';
                progress.message = error.name === 'AbortError' ? '已停止补录，已完成的记忆已保留。'
                    : `补录未完成：${error.message}。已完成的记忆已保留。`;
                if (error.name !== 'AbortError') console.error('[记忆补录] 失败：', error.message);
            } finally {
                if (_classicBatchExtractAbort === batchController) {
                    _classicBatchExtractAbort = null;
                    isClassicBatchExtracting.value = false;
                }
            }
        };

        const startAutomaticMemoryPatrol = () => {
            if (!memorySettings.enabled || !currentCharacter.value || !_classicMemoriesLoaded) return Promise.resolve(false);
            if (isClassicBatchExtracting.value) {
                _classicBatchRescanRequested = true;
                return Promise.resolve(false);
            }
            return startClassicBatchMemoryExtraction({ manual: false });
        };

        const startBatchMemoryExtraction = () => {
            showMemoryBackfillModal.value = true;
            return startClassicBatchMemoryExtraction({ manual: true });
        };

        watch(() => [memorySettings.enabled, memorySettings.mode, memorySettings.classicModel, memorySettings.embeddingModel, settings.apiUrl], () => {
            abortClassicBatchExtraction();
        });

        // Character Management
        const createNewCharacter = () => {
            editingCharacter.id = undefined;
            editingCharacter.data = {
                name: 'New Character',
                description: '',
                first_mes: 'Hello!',
                alternate_greetings: [],
                avatar: defaultAvatar,
                personality: '',
                mes_example: '',
                uuid: generateUUID(),
                createdAt: Date.now(),
                uiTemplates: []
            };
            editorTab.value = 'basic';
            showCharacterEditor.value = true;
        };

        const editCharacter = (index) => {
            const char = characters.value[index];
            if (!char) {
                console.error('Invalid character index:', index);
                return;
            }
            editingCharacter.id = index;
            editingCharacter.data = JSON.parse(JSON.stringify(char));
            editorTab.value = 'basic';
            showCharacterEditor.value = true;
        };

        let savingCharacter = false;
        const saveCharacter = async () => {
            if (savingCharacter) return;
            const characterRegexScripts = (editingCharacter.data.regexScripts || [])
                .map(script => normalizeRegexScript({ ...script, scope: 'character' }, 'character'))
                .filter(script => script.scope !== 'global');
            const normalizedCharacterData = {
                ...editingCharacter.data,
                ...cardUtils.greetingFields(editingCharacter.data),
                regexScripts: characterRegexScripts,
                uiTemplates: (editingCharacter.data.uiTemplates || []).map(template => normalizeUiTemplate({ ...template, scope: 'character' }))
            };
            delete normalizedCharacterData.scenario;
            const index = editingCharacter.id ?? characters.value.length;
            const previous = characters.value[index];
            savingCharacter = true;
            suspendCharacterAutoSave = true;
            try {
                characters.value[index] = normalizedCharacterData;
                await saveCharactersNow();
                showCharacterEditor.value = false;
                showToast('角色已保存', 'success');
            } catch (error) {
                if (previous) characters.value[index] = previous;
                else characters.value.splice(index, 1);
                showToast(`角色保存失败：${error.message || '请稍后重试'}`, 'error');
            } finally {
                suspendCharacterAutoSave = false;
                savingCharacter = false;
            }
        };

        const createUiTemplate = () => {
            editingUiTemplate.id = undefined;
            editingUiTemplate.tab = 'edit';
            const data = normalizeUiTemplate({ scope: currentCharacter.value ? 'character' : 'global' });
            editingUiTemplate.data = {
                ...data,
                previewVariableState: cloneUiObject(data.initialVariableState || data.variableState),
                variableStateText: JSON.stringify(data.initialVariableState || data.variableState, null, 2),
                variableSchemaText: stringifyUiSchema(data.variableSchema)
            };
            showUiTemplateEditor.value = true;
        };

        const editUiTemplate = (index) => {
            const template = currentUiTemplates.value[index];
            if (!template) return;
            editingUiTemplate.id = template.id;
            editingUiTemplate.tab = 'history';
            const data = normalizeUiTemplate(JSON.parse(JSON.stringify(template)));
            editingUiTemplate.data = {
                ...data,
                previewVariableState: cloneUiObject(data.initialVariableState || data.variableState),
                variableStateText: JSON.stringify(data.initialVariableState || data.variableState || {}, null, 2),
                variableSchemaText: stringifyUiSchema(data.variableSchema)
            };
            showUiTemplateEditor.value = true;
        };

        const saveUiTemplate = () => {
            if (!currentCharacter.value && editingUiTemplate.data.scope !== 'global') return;
            let initialVariableState = {};
            try {
                initialVariableState = JSON.parse(editingUiTemplate.data.variableStateText || '{}');
            } catch (e) {
                showToast('变量 JSON 格式不正确', 'error');
                return;
            }
            let variableSchema = '';
            const schemaText = (editingUiTemplate.data.variableSchemaText || '').trim();
            if (schemaText) {
                try {
                    variableSchema = JSON.parse(schemaText);
                } catch (e) {
                    variableSchema = schemaText;
                }
            }
            const existingTemplate = editingUiTemplate.id !== undefined ? currentUiTemplates.value.find(template => template.id === editingUiTemplate.id) : null;
            const runtimeVariableState = existingTemplate ? cloneUiObject(existingTemplate.variableState || initialVariableState) : initialVariableState;
            const template = normalizeUiTemplate({
                ...editingUiTemplate.data,
                initialVariableState,
                variableState: runtimeVariableState,
                variableSchema
            });
            delete template.variableStateText;
            delete template.variableSchemaText;
            delete template.previewVariableState;
            if (editingUiTemplate.id !== undefined) {
                const oldScope = existingTemplate?.scope || 'character';
                const oldList = getUiTemplateListByScope(oldScope);
                const oldIndex = oldList.findIndex(item => item.id === editingUiTemplate.id);
                if (oldIndex !== -1) oldList.splice(oldIndex, 1);
            }
            const list = getUiTemplateListByScope(template.scope);
            const targetIndex = list.findIndex(item => item.id === template.id);
            if (targetIndex !== -1) {
                list[targetIndex] = template;
            } else {
                list.push(template);
            }
            showUiTemplateEditor.value = false;
            saveData({ saveMemories: false });
            showToast('UI模板已保存', 'success');
        };

        const deleteUiTemplate = (index) => {
            confirmAction('确定要删除这个UI模板吗？此操作无法撤销。', () => {
                const template = currentUiTemplates.value[index];
                const list = getUiTemplateListByScope(template?.scope);
                const targetIndex = list.findIndex(item => item.id === template?.id);
                if (targetIndex !== -1) list.splice(targetIndex, 1);
                saveData();
                showToast('UI模板已删除', 'success');
            });
        };

        const downloadJsonFile = (data, fileName) => {
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
            return cardUtils.downloadBlob(blob, fileName);
        };

        const readJsonFileInput = (event, handleData, handleError) => {
            const input = event.target;
            const file = input.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = async ({ target }) => {
                try {
                    await handleData(JSON.parse(target.result));
                } catch (error) {
                    handleError(error);
                } finally {
                    input.value = '';
                }
            };
            reader.onerror = () => {
                handleError(reader.error || new Error('读取文件失败'));
                input.value = '';
            };
            reader.readAsText(file);
        };

        const importUiTemplates = (event) => readJsonFileInput(event, data => {
            const templates = Array.isArray(data) ? data : (Array.isArray(data.templates) ? data.templates : []);
            if (!templates.length) throw new Error('未找到模板数组');
            const normalized = templates.map(t => {
                const cleanTemplate = sanitizeUiTemplateImportEntry(t);
                return normalizeUiTemplate({ ...cleanTemplate, id: generateUUID(), enabled: cleanTemplate.enabled === true });
            });
            const globalTemplates = normalized.filter(template => template.scope === 'global');
            const characterTemplates = normalized.filter(template => template.scope !== 'global');
            if (characterTemplates.length && !currentCharacter.value) {
                showToast('绑定角色卡的模板需要先选择角色卡', 'warning');
                return;
            }
            ensureGlobalUiTemplates().push(...globalTemplates);
            ensureCurrentUiTemplates().push(...characterTemplates);
            saveData();
            showToast(`成功导入 ${normalized.length} 个UI模板`, 'success');
        }, error => showToast(`UI模板导入失败: ${error.message}`, 'error'));

        const deleteCharacterData = async (char, legacyIndex, knownStorageKeys = null) => {
            if (!getMainDb()) await initDB();
            await tavern.revoke(char.uuid);
            let savedBranches = null;
            if (char.uuid) {
                try { savedBranches = await getScopedStoredValue('branches', char.uuid); } catch (_) { }
            }
            const branchList = currentCharacter.value?.uuid === char.uuid
                ? storyBranches.value
                : (Array.isArray(savedBranches?.branches) ? savedBranches.branches : []);
            const branchScopeIds = new Set(branchList
                .filter(branch => branch?.id && branch.id !== STORY_BRANCH_MAIN_ID)
                .map(branch => getStoryBranchScopeIdForSession(
                    char.uuid,
                    currentCharacter.value?.uuid === char.uuid ? activeStorySessionId.value : STORY_SESSION_MAIN_ID,
                    branch.id
                )));
            if (char.uuid) {
                const storageKeys = knownStorageKeys || (await Promise.all([
                    readStorageKeys(getMainDb()),
                    readStorageKeys(getLegacyDb())
                ])).flat();
                storageKeys.forEach(key => {
                    const logicalKey = getStorageLogicalKey(key);
                    const storageName = CHARACTER_SCOPED_STORAGE_NAMES
                        .find(name => logicalKey.startsWith(`${name}_`));
                    const scopeId = storageName ? logicalKey.slice(storageName.length + 1) : '';
                    if (scopeId && getStorySessionOwnerId(scopeId) === char.uuid && scopeId !== char.uuid) {
                        branchScopeIds.add(scopeId);
                    }
                });
            }
            const allBranchScopeIds = [...branchScopeIds];
            const ids = [...new Set([char.uuid, legacyIndex, ...allBranchScopeIds].filter(id => id !== undefined && id !== null))];
            await Promise.all(ids.flatMap(id => CHARACTER_SCOPED_STORAGE_NAMES
                .map(name => deleteScopedStoredValue(name, id))));

            if (!char.uuid) return;
            ensureGlobalUiTemplates().forEach(template => {
                if (!template.runtimeByCharacter) return;
                [char.uuid, ...allBranchScopeIds].forEach(scopeId => delete template.runtimeByCharacter[scopeId]);
            });
        };

        const finishCharacterDeletion = async () => {
            await Promise.all([
                saveCharactersNow(),
                saveMemorySettingsNow(),
                setStoredValue('global_ui_templates', globalUiTemplates.value),
                currentCharacterIndex.value >= 0
                    ? setStoredValue('last_active_char', currentCharacterIndex.value)
                    : deleteStoredValue('last_active_char')
            ]);
        };

        const stopCurrentCharacterWork = async () => {
            if (isConversationBusy.value) {
                stopGeneration();
                if (!await waitForConversationIdle()) {
                    showToast('正在停止生成，请稍后再删除角色', 'warning');
                    return false;
                }
            }
            await flushPendingChatHistorySave();
            abortConversationBackgroundWork();
            return true;
        };

        const clearCurrentCharacterData = () => {
            _characterSwitchEpoch++;
            currentCharacterIndex.value = -1;
            chatHistory.value = [];
            classicMemories.value = [];
            storySessions.value = [];
            activeStorySessionId.value = STORY_SESSION_MAIN_ID;
            selectedStorySessionId.value = STORY_SESSION_MAIN_ID;
            storyBranches.value = [];
            activeStoryBranchId.value = STORY_BRANCH_MAIN_ID;
            selectedStoryBranchId.value = STORY_BRANCH_MAIN_ID;
            storyRouteDragState = null;
            storyRouteMapDragging.value = false;
            suppressStoryRouteNodeClick = false;
            showStoryBranchModal.value = false;
            showSessionManagerModal.value = false;
            _classicMemoriesLoaded = false;
        };

        const deleteCharacter = (index) => {
            confirmAction('确定要删除这个角色吗？此操作无法撤销。', async () => {
                try {
                    const char = characters.value[index];
                    if (!char) return;
                    const isCurrent = currentCharacterIndex.value === index;
                    if (isCurrent && !await stopCurrentCharacterWork()) return;

                    await deleteCharacterData(char, index);

                    suspendCharacterAutoSave = true;
                    characters.value.splice(index, 1);
                    if (isCurrent) {
                        clearCurrentCharacterData();
                    } else if (currentCharacterIndex.value > index) {
                        currentCharacterIndex.value--;
                    }
                    await finishCharacterDeletion();
                    showToast('角色已删除', 'success');
                } catch (err) {
                    console.error('Failed to delete character or associated data:', err);
                    showToast('删除角色失败', 'error');
                } finally {
                    suspendCharacterAutoSave = false;
                }
            });
        };

        const toggleCharacterFavorite = (index) => {
            const char = characters.value[index];
            if (!char) return;

            if (isCharacterFavorite(char)) {
                const { favoriteAt, ...characterData } = char;
                characters.value[index] = characterData;
                showToast('已取消收藏', 'info');
            } else {
                characters.value[index] = {
                    ...char,
                    favoriteAt: Date.now()
                };
                showToast('已收藏角色卡', 'success');
            }
            saveCharactersNow().catch(error => {
                console.error('Save character favorite failed:', error);
                showToast('收藏状态保存失败', 'error');
            });
        };

        const toggleBatchDeleteMode = () => {
            isBatchDeleteMode.value = !isBatchDeleteMode.value;
            selectedCharacterIndices.value.clear();
        };

        const toggleCharacterSelection = (index) => {
            if (selectedCharacterIndices.value.has(index)) {
                selectedCharacterIndices.value.delete(index);
            } else {
                selectedCharacterIndices.value.add(index);
            }
        };

        const batchDeleteCharacters = () => {
            if (selectedCharacterIndices.value.size === 0) return;

            confirmAction(`确定要删除选中的 ${selectedCharacterIndices.value.size} 个角色吗？此操作无法撤销。`, async () => {
                try {
                    const currentUUID = currentCharacter.value ? currentCharacter.value.uuid : null;
                    const indices = Array.from(selectedCharacterIndices.value).sort((a, b) => b - a);
                    const deletingCurrent = indices.includes(currentCharacterIndex.value);
                    if (deletingCurrent && !await stopCurrentCharacterWork()) return;
                    if (!getMainDb()) await initDB();
                    const storageKeys = (await Promise.all([
                        readStorageKeys(getMainDb()),
                        readStorageKeys(getLegacyDb())
                    ])).flat();

                    suspendCharacterAutoSave = true;
                    for (const index of indices) {
                        const char = characters.value[index];
                        if (!char) continue;
                        await deleteCharacterData(char, index, storageKeys);
                        characters.value.splice(index, 1);
                    }

                    if (deletingCurrent) {
                        clearCurrentCharacterData();
                    } else if (currentUUID) {
                        const newIndex = characters.value.findIndex(c => c.uuid === currentUUID);
                        currentCharacterIndex.value = newIndex;
                    } else {
                        currentCharacterIndex.value = -1;
                    }

                    await finishCharacterDeletion();
                    showToast('删除成功', 'success');
                    toggleBatchDeleteMode();
                } catch (err) {
                    console.error('Batch delete failed:', err);
                    showToast('删除失败', 'error');
                } finally {
                    suspendCharacterAutoSave = false;
                }
            });
        };

        const enforceSpecialRules = () => {
            // 1. NAI画图正则
            const imageGenRegexName = 'NAI画图正则';
            const imageGenRegexContent = {
                name: imageGenRegexName,
                regex: getImageTagRegex().toString(),
                replacement: imageCardTemplate,
                placement: [2],
                markdownOnly: true,
                promptOnly: false,
                scope: 'global',
                enabled: isAutoImageGenEnabled.value
            };
            // 查找当前是否已存在新命名的正则
            const newRegexIndex = regexScripts.value.findIndex(r => r.name === imageGenRegexName);

            if (newRegexIndex !== -1) {
                // 如果已存在，保留目前的启用状态并更新内容
                imageGenRegexContent.enabled ||= regexScripts.value[newRegexIndex].enabled;
                regexScripts.value.splice(newRegexIndex, 1);
            }

            // 添加新的到首位
            regexScripts.value.unshift(imageGenRegexContent);

            // 2. 自动生图世界书
            const autoImageGenWIName = '自动生图';
            const imageGenCount = Math.min(8, Math.max(2, Number(settings.imageGenCount) || 2));
            const autoImageGenWIContent = {
                comment: autoImageGenWIName,
                keys: [],
                content: BUILTIN_PROMPTS.buildAutoImageGenPrompt(imageGenCount),
                constant: true,
                enabled: false, // Default closed
                scope: 'global',
                position: 'at_depth',
                depth: 4,
                order: 100,
                useProbability: false,
                probability: 100
            };

            const wiIndex = worldInfo.value.findIndex(w => w.comment === autoImageGenWIName);
            if (wiIndex !== -1) {
                // 存在，保留启用状态并更新内容
                autoImageGenWIContent.enabled = worldInfo.value[wiIndex].enabled;
                worldInfo.value.splice(wiIndex, 1);
            }
            // 添加新的到首位
            worldInfo.value.unshift(autoImageGenWIContent);

        };

        const LEGACY_AVATAR_MAX_BYTES = 10 * 1024 * 1024;
        const LEGACY_AVATAR_TIMEOUT_MS = 30000;
        const LEGACY_AVATAR_TRANSIENT_RETRY_MS = 30000;
        const LEGACY_AVATAR_MAX_TRANSIENT_RETRIES = 3;
        const legacyAvatarRecoveryFailed = new Map();
        let legacyAvatarFailureScopeToken = '';
        let legacyAvatarFailureScopeBaseUrl = '';
        let legacyAvatarRecoveryPromise = null;
        let legacyAvatarRecoveryRerun = false;
        let legacyAvatarActiveController = null;
        let legacyAvatarRetryTimer = null;

        const clearLegacyAvatarRetryTimer = () => {
            if (legacyAvatarRetryTimer !== null) {
                clearTimeout(legacyAvatarRetryTimer);
                legacyAvatarRetryTimer = null;
            }
        };

        const getLegacySta1nRecoverySnapshot = () => ({
            token: String(imageProviderKeys['sta1n-nai'] || '').trim(),
            baseUrl: String(settings.imageProviders['sta1n-nai']?.baseUrl || '').trim()
        });

        const isSameLegacySta1nSnapshot = (a, b) => a.token === b.token && a.baseUrl === b.baseUrl;

        const syncLegacyAvatarFailureScope = (snapshot) => {
            if (legacyAvatarFailureScopeToken !== snapshot.token
                || legacyAvatarFailureScopeBaseUrl !== snapshot.baseUrl) {
                legacyAvatarRecoveryFailed.clear();
                legacyAvatarFailureScopeToken = snapshot.token;
                legacyAvatarFailureScopeBaseUrl = snapshot.baseUrl;
            }
        };

        const shouldSkipLegacyAvatarUrl = (url) => {
            const entry = legacyAvatarRecoveryFailed.get(url);
            if (!entry) return false;
            if (entry.permanent) return true;
            return Date.now() < entry.retryAt;
        };

        const markLegacyAvatarFailure = (url, permanent = false) => {
            const previous = legacyAvatarRecoveryFailed.get(url);
            if (!permanent && previous?.permanent) return;
            const previousAttempts = previous?.attempts || 0;
            const attempts = previousAttempts + 1;
            const exhausted = !permanent && attempts > LEGACY_AVATAR_MAX_TRANSIENT_RETRIES;
            const finalPermanent = permanent || exhausted;
            legacyAvatarRecoveryFailed.set(url, {
                permanent: finalPermanent,
                attempts,
                retryAt: finalPermanent ? Infinity : Date.now() + LEGACY_AVATAR_TRANSIENT_RETRY_MS
            });
        };

        const cancelResponseBody = (response) => {
            try {
                const result = response?.body?.cancel?.();
                if (result && typeof result.catch === 'function') result.catch(() => {});
            } catch (_) { }
        };

        const scheduleLegacyAvatarRetry = () => {
            if (colabDefault.value) return;
            clearLegacyAvatarRetryTimer();
            if (!_initComplete) return;
            const snapshot = getLegacySta1nRecoverySnapshot();
            if (!snapshot.token) return;
            if (legacyAvatarFailureScopeToken !== snapshot.token
                || legacyAvatarFailureScopeBaseUrl !== snapshot.baseUrl) return;
            const activeUrls = new Set(characters.value.map(char => char?.avatar).filter(url => typeof url === 'string' && url));
            let earliestRetryAt = Infinity;
            for (const [url, entry] of legacyAvatarRecoveryFailed.entries()) {
                if (!activeUrls.has(url)) {
                    legacyAvatarRecoveryFailed.delete(url);
                    continue;
                }
                if (!entry || entry.permanent) continue;
                if (Number.isFinite(entry.retryAt)) {
                    earliestRetryAt = Math.min(earliestRetryAt, entry.retryAt);
                }
            }
            if (!Number.isFinite(earliestRetryAt)) return;
            const delay = Math.max(1000, earliestRetryAt - Date.now());
            legacyAvatarRetryTimer = setTimeout(() => {
                legacyAvatarRetryTimer = null;
                void recoverLegacySta1nAvatars();
            }, delay);
        };

        const readResponseBytesWithLimit = async (response, maxBytes) => {
            if (!response.body || typeof response.body.getReader !== 'function') {
                cancelResponseBody(response);
                throw new Error('LEGACY_AVATAR_NO_STREAM');
            }
            const reader = response.body.getReader();
            const chunks = [];
            let total = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (!value) continue;
                    total += value.byteLength;
                    if (total > maxBytes) {
                        try { await reader.cancel(); } catch (_) { }
                        throw new Error('LEGACY_AVATAR_TOO_LARGE');
                    }
                    chunks.push(value);
                }
            } finally {
                try { reader.releaseLock(); } catch (_) { }
            }
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
                merged.set(chunk, offset);
                offset += chunk.byteLength;
            }
            return merged;
        };

        const verifyDecodableImageBlob = async (blob) => {
            if (typeof createImageBitmap === 'function') {
                const bitmap = await createImageBitmap(blob);
                try {
                    return bitmap.width > 0 && bitmap.height > 0;
                } finally {
                    try { bitmap.close(); } catch (_) { }
                }
            }
            return new Promise((resolve) => {
                const url = URL.createObjectURL(blob);
                const img = new Image();
                const done = (ok) => {
                    URL.revokeObjectURL(url);
                    resolve(ok);
                };
                img.onload = () => done(img.naturalWidth > 0 && img.naturalHeight > 0);
                img.onerror = () => done(false);
                img.src = url;
            });
        };

        const recoverLegacySta1nAvatars = async () => {
            if (colabDefault.value) return;
            if (!_initComplete) return;
            const initialSnapshot = getLegacySta1nRecoverySnapshot();
            if (!initialSnapshot.token) return;
            clearLegacyAvatarRetryTimer();
            if (legacyAvatarRecoveryPromise) {
                legacyAvatarRecoveryRerun = true;
                return legacyAvatarRecoveryPromise;
            }
            const isLegacyUrl = RPHubImageProviders?.isLegacySta1nGenerateUrl;
            const rewriteUrl = RPHubImageProviders?.rewriteLegacySta1nGenerateToken;
            const detectMime = RPHubImageProviders?.detectRasterImageMime;
            if (!isLegacyUrl || !rewriteUrl || !detectMime) return;

            legacyAvatarRecoveryPromise = (async () => {
                const snapshot = getLegacySta1nRecoverySnapshot();
                if (!snapshot.token) return;
                syncLegacyAvatarFailureScope(snapshot);
                const candidates = characters.value
                    .filter(char => char && isLegacyUrl(char.avatar, snapshot.baseUrl) && !shouldSkipLegacyAvatarUrl(char.avatar))
                    .map(char => ({ char, originalUrl: char.avatar }));
                if (!candidates.length) return;

                const appliedChanges = [];
                try {
                    for (const { char, originalUrl } of candidates) {
                        if (!isSameLegacySta1nSnapshot(snapshot, getLegacySta1nRecoverySnapshot())) {
                            legacyAvatarRecoveryRerun = true;
                            break;
                        }
                        if (shouldSkipLegacyAvatarUrl(originalUrl)) continue;
                        if (!characters.value.includes(char) || char.avatar !== originalUrl) continue;

                        const requestUrl = rewriteUrl(originalUrl, snapshot.token, snapshot.baseUrl);
                        if (!requestUrl) {
                            markLegacyAvatarFailure(originalUrl, true);
                            continue;
                        }

                        const controller = new AbortController();
                        legacyAvatarActiveController = controller;
                        const timeoutId = setTimeout(() => controller.abort(), LEGACY_AVATAR_TIMEOUT_MS);
                        try {
                            const response = await fetch(requestUrl, {
                                method: 'GET',
                                mode: 'cors',
                                credentials: 'omit',
                                redirect: 'error',
                                signal: controller.signal
                            });
                            if (!isSameLegacySta1nSnapshot(snapshot, getLegacySta1nRecoverySnapshot())) {
                                cancelResponseBody(response);
                                legacyAvatarRecoveryRerun = true;
                                break;
                            }
                            if (!response.ok) {
                                cancelResponseBody(response);
                                markLegacyAvatarFailure(originalUrl, response.status === 401 || response.status === 403);
                                continue;
                            }
                            const contentLength = Number(response.headers.get('content-length') || 0);
                            if (Number.isFinite(contentLength) && contentLength > LEGACY_AVATAR_MAX_BYTES) {
                                cancelResponseBody(response);
                                markLegacyAvatarFailure(originalUrl, true);
                                continue;
                            }
                            const contentType = response.headers.get('content-type') || '';
                            const bytes = await readResponseBytesWithLimit(response, LEGACY_AVATAR_MAX_BYTES);
                            if (!isSameLegacySta1nSnapshot(snapshot, getLegacySta1nRecoverySnapshot())) {
                                legacyAvatarRecoveryRerun = true;
                                break;
                            }
                            const mime = detectMime(bytes, contentType);
                            if (!mime) {
                                let isAuthError = false;
                                if (contentType.toLowerCase().includes('svg') || bytes.length > 0) {
                                    try {
                                        const previewText = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 1024));
                                        isAuthError = /(密钥无效|已被禁用|invalid\s*token|token\s*invalid|unauthorized)/i.test(previewText);
                                    } catch (_) { }
                                }
                                markLegacyAvatarFailure(originalUrl, isAuthError);
                                // Stop hammering the endpoint only on explicit authentication failures.
                                if (isAuthError) break;
                                continue;
                            }
                            const blob = new Blob([bytes], { type: mime });
                            const decoded = await verifyDecodableImageBlob(blob);
                            if (!decoded) {
                                markLegacyAvatarFailure(originalUrl, false);
                                continue;
                            }
                            const dataUrl = await cardUtils.blobToDataUrl(blob);
                            if (!isSameLegacySta1nSnapshot(snapshot, getLegacySta1nRecoverySnapshot())) {
                                legacyAvatarRecoveryRerun = true;
                                break;
                            }
                            if (!characters.value.includes(char) || char.avatar !== originalUrl) continue;
                            char.avatar = dataUrl;
                            appliedChanges.push({ char, originalUrl, dataUrl });
                        } catch (error) {
                            const permanent = error?.message === 'LEGACY_AVATAR_TOO_LARGE';
                            if (isSameLegacySta1nSnapshot(snapshot, getLegacySta1nRecoverySnapshot())) {
                                markLegacyAvatarFailure(originalUrl, permanent);
                            }
                        } finally {
                            clearTimeout(timeoutId);
                            if (legacyAvatarActiveController === controller) {
                                legacyAvatarActiveController = null;
                            }
                        }
                    }
                } finally {
                    if (appliedChanges.length > 0) {
                        let committed = false;
                        try {
                            const result = await saveCharactersNow();
                            committed = result !== false;
                        } catch (error) {
                            console.error('Save recovered avatars failed:', error);
                        }
                        if (committed) {
                            showToast(`已自动修复并本地化 ${appliedChanges.length} 张角色卡封面`, 'success');
                        } else {
                            const snapshotStillMatches = isSameLegacySta1nSnapshot(snapshot, getLegacySta1nRecoverySnapshot());
                            const failedRollbackUrls = new Set();
                            for (const change of appliedChanges) {
                                if (change.char.avatar === change.dataUrl) {
                                    change.char.avatar = change.originalUrl;
                                    if (snapshotStillMatches && characters.value.includes(change.char)) {
                                        failedRollbackUrls.add(change.originalUrl);
                                    }
                                }
                            }
                            for (const url of failedRollbackUrls) {
                                markLegacyAvatarFailure(url, false);
                            }
                        }
                    }
                }
            })().finally(() => {
                legacyAvatarRecoveryPromise = null;
                if (legacyAvatarRecoveryRerun) {
                    legacyAvatarRecoveryRerun = false;
                    void recoverLegacySta1nAvatars();
                } else {
                    scheduleLegacyAvatarRetry();
                }
            });

            return legacyAvatarRecoveryPromise;
        };

        watch(colabDefault, enabled => {
            if (enabled) {
                activeProbeAbortController?.abort();
                clearLegacyAvatarRetryTimer();
                legacyAvatarActiveController?.abort();
                if (imageGenStatus.value === 'checking') imageGenStatus.value = 'unknown';
            } else if (_initComplete) {
                checkImageGenStatus();
                fetchQuota();
                void recoverLegacySta1nAvatars();
            }
        });
        watch(() => [imageProviderKeys['sta1n-nai'], settings.imageProviders['sta1n-nai']?.baseUrl], () => {
            if (!_initComplete) return; // 恢复密钥时，全局资料还没有读完。
            clearLegacyAvatarRetryTimer();
            if (legacyAvatarActiveController) legacyAvatarActiveController.abort();
            saveData({ saveChat: false, saveCharacters: false });
            if (settings.imageProviderId === 'sta1n-nai') fetchQuota();
            void recoverLegacySta1nAvatars();
        });

        const prepareLoadedChatHistoryForDisplay = (messages = []) => messages
            .filter(msg => msg !== null && msg !== undefined)
            .map(msg => {
                if (msg.isSelf === undefined) {
                    msg.isSelf = msg.role === 'user';
                }
                if (msg.role === 'user' || msg.role === 'assistant') {
                    delete msg.skipReveal;
                    msg.shouldAnimate = true;
                }
                if (msg.role === 'assistant' && msg.isSummaryOpen === undefined && hasThinkingOrTools(msg)) {
                    msg.isSummaryOpen = false;
                }
                if (msg.role === 'assistant' && Array.isArray(msg.styleFilterHits)) {
                    msg.styleFilterHits = msg.styleFilterHits
                        .map(normalizeStyleFilterHit)
                        .filter(Boolean);
                    if (!msg.styleFilterHits.length) delete msg.styleFilterHits;
                } else {
                    delete msg.styleFilterHits;
                }
                return msg;
            });

        const createInitialChatHistory = (char, greetingIndex = 0) => {
            const content = char && cardUtils.playableGreetings(char)[greetingIndex];
            return content ? [{ role: 'assistant', name: char.name, content, greetingIndex }] : [];
        };

        const greetingChoice = computed(() => {
            if (!currentCharacter.value || chatHistory.value.length !== 1 || isConversationBusy.value
                || switchingConversation.value) return null;
            const first = chatHistory.value[0];
            if (first.role !== 'assistant' || first.greetingLocked || first.isEditing_Message) return null;
            const items = cardUtils.playableGreetings(currentCharacter.value);
            if (items.length < 2) return null;
            // Match older chats and reordered cards by text, without replacing a custom opening.
            const current = items[first.greetingIndex] === first.content ? first.greetingIndex : items.indexOf(first.content);
            return current < 0 ? null : {
                current, count: items.length, labels: items.map(cardUtils.greetingLabel),
                helperTextMode: helperTextMode.value && !tavern.ui.active
            };
        });

        const switchGreeting = (step) => {
            const choice = greetingChoice.value;
            if (!choice) return;
            const index = (choice.current + step + choice.count) % choice.count;
            if (index === choice.current) return;
            clearPendingCardInteraction();
            cancelBookSavesFrom(0);
            chatHistory.value = createInitialChatHistory(currentCharacter.value, index);
            saveChatHistoryNow();
            scrollChatToBottom();
        };

        const tavern = window.useTavernHelper({
            card: currentCharacter, characters, history: chatHistory, user, input: userInput,
            presets, settings, isPresetEnabled,
            scope: getCurrentStoryBranchScopeId, generating: isGenerating,
            switching: () => switchingConversation.value,
            canSwipe: () => !!greetingChoice.value,
            selectOpening: index => switchGreeting(index - greetingChoice.value.current),
            save: saveChatHistoryNow, saveBook: saveTavernBook, toast: showToast,
            mainText: msg => msg.role === 'assistant' ? parseCot(msg.content || '').main : msg.content || ''
        });

        const tavernHintDismissed = ref(false);
        const isTavernPanelCollapsed = ref(false);
        const tavernSettingsFromChat = ref(false);
        watch([currentView, () => currentCharacter.value?.uuid], ([view]) => {
            tavernHintDismissed.value = false;
            if (view !== 'settings') tavernSettingsFromChat.value = false;
        });
        const openTavernSettings = async () => {
            const exited = await exitChatFullscreen();
            if (!exited || isChatFullscreen.value || currentView.value !== 'chat') return;
            tavernSettingsFromChat.value = true;
            currentView.value = 'settings';
            await nextTick();
            const section = document.getElementById('tavern-helper-settings');
            section?.scrollIntoView({ block: 'start' });
            section?.focus({ preventScroll: true });
        };
        const tavernHint = computed(() => {
            const helper = tavern.ui;
            if (currentView.value !== 'chat' || switchingConversation.value || !helper.available
                || tavernHintDismissed.value || showAutoImageGenModal.value || showUserSetupModal.value) return null;
            if (!helper.installed) return { label: '安装助手', run: helper.install };
            if (!helper.enabled) return { label: '全局启用', run: helper.toggle };
            const needsPack = helper.mode === 'enhanced' && (!helper.pack.enabled || (helper.authorized && !helper.enhanced));
            if (helper.mode === 'native' || needsPack) {
                return { label: '前往设置', run: openTavernSettings, settingsOnly: true };
            }
            if (!helper.authorized) return { label: '授权此卡', run: helper.authorize };
            return null;
        });

        const getStoredChatHistoryWithRetry = async (id) => {
            for (let attempt = 1; attempt <= 3; attempt++) {
                try {
                    return await getScopedStoredValue('chat', id, { track: true });
                } catch (error) {
                    if (attempt === 3 || !isRetryableChatStorageError(error)) throw error;
                    await new Promise(resolve => setTimeout(resolve, attempt * 250));
                }
            }
        };

        const loadStoredChatHistory = async (char, fallbackIndex = null, storyScopeId = char?.uuid) => {
            let savedChat = await getStoredChatHistoryWithRetry(storyScopeId);
            if (savedChat === undefined && storyScopeId === char?.uuid && Number.isInteger(fallbackIndex)) {
                savedChat = await getStoredChatHistoryWithRetry(fallbackIndex);
            }
            if (savedChat === undefined) return createInitialChatHistory(char);
            if (!Array.isArray(savedChat)) {
                throw new TypeError('保存的聊天记录格式不是数组');
            }
            if (savedChat.some(message => message !== null && (typeof message !== 'object' || Array.isArray(message)))) {
                throw new TypeError('保存的聊天记录包含无效消息');
            }
            return savedChat.length > 0
                ? prepareLoadedChatHistoryForDisplay(savedChat)
                : createInitialChatHistory(char);
        };

        const createMainStorySession = (char) => ({
            id: STORY_SESSION_MAIN_ID,
            name: '主会话',
            createdAt: Number(char?.createdAt) || Date.now(),
            updatedAt: Date.now()
        });

        const normalizeStorySessions = (char, saved) => {
            const source = Array.isArray(saved?.sessions) ? saved.sessions : [];
            const seen = new Set();
            const sessions = source.map((session, index) => {
                const id = String(session?.id || '').trim();
                if (!id || seen.has(id)) return null;
                seen.add(id);
                return {
                    id,
                    name: id === STORY_SESSION_MAIN_ID
                        ? '主会话'
                        : String(session?.name || `新会话 ${index}`).trim().slice(0, 30) || `新会话 ${index}`,
                    createdAt: Number(session?.createdAt) || Date.now(),
                    updatedAt: Number(session?.updatedAt) || Number(session?.createdAt) || Date.now()
                };
            }).filter(Boolean);
            if (!seen.has(STORY_SESSION_MAIN_ID)) sessions.unshift(createMainStorySession(char));
            return sessions;
        };

        const saveStorySessionsForCharacter = async (char = currentCharacter.value, sessionState = {}) => {
            if (!char?.uuid) return;
            if (!getMainDb()) await initDB();
            await setScopedStoredValue('sessions', char.uuid, {
                version: 1,
                activeSessionId: sessionState.activeSessionId
                    ?? (currentCharacter.value?.uuid === char.uuid ? activeStorySessionId.value : STORY_SESSION_MAIN_ID),
                sessions: cloneForStorage(sessionState.sessions ?? (
                    currentCharacter.value?.uuid === char.uuid ? storySessions.value : [createMainStorySession(char)]
                ))
            }, { clone: false });
        };

        const readStorySessionsForCharacter = async (char) => {
            if (!getMainDb()) await initDB();
            const saved = await getScopedStoredValue('sessions', char.uuid);
            const sessions = normalizeStorySessions(char, saved);
            const requestedActiveId = String(saved?.activeSessionId || STORY_SESSION_MAIN_ID);
            const activeSessionId = sessions.some(session => session.id === requestedActiveId)
                ? requestedActiveId
                : STORY_SESSION_MAIN_ID;
            if (!saved || !saved.sessions?.some(session => String(session?.id) === STORY_SESSION_MAIN_ID)) {
                await saveStorySessionsForCharacter(char, { activeSessionId, sessions });
            }
            return { activeSessionId, sessions };
        };

        const saveStoryBranchesForCharacter = async (
            char = currentCharacter.value,
            branchState = {},
            sessionId = currentCharacter.value?.uuid === char?.uuid ? activeStorySessionId.value : STORY_SESSION_MAIN_ID
        ) => {
            if (!char?.uuid) return;
            if (!getMainDb()) await initDB();
            const sessionScopeId = getStorySessionScopeId(char.uuid, sessionId);
            await setScopedStoredValue('branches', sessionScopeId, {
                version: 1,
                activeBranchId: branchState.activeBranchId ?? activeStoryBranchId.value,
                branches: branchState.branches ?? storyBranches.value
            });
        };

        const saveStoryBranchesAndRuntime = (char, branchState, sessionId = activeStorySessionId.value) => Promise.all([
            saveStoryBranchesForCharacter(char, branchState, sessionId),
            saveStorySessionsForCharacter(char, { activeSessionId: sessionId }),
            saveMemorySettingsNow(),
            setStoredValue('global_ui_templates', globalUiTemplates.value),
            saveCharactersNow()
        ]);

        const readStoryBranchesForCharacter = async (
            char,
            sessionId = currentCharacter.value?.uuid === char?.uuid ? activeStorySessionId.value : STORY_SESSION_MAIN_ID
        ) => {
            if (!getMainDb()) await initDB();
            const sessionScopeId = getStorySessionScopeId(char.uuid, sessionId);
            const saved = await getScopedStoredValue('branches', sessionScopeId);
            const branches = normalizeStoryBranches(char, saved);
            const requestedActiveId = String(saved?.activeBranchId || STORY_BRANCH_MAIN_ID);
            const activeBranchId = branches.some(branch => branch.id === requestedActiveId)
                ? requestedActiveId
                : STORY_BRANCH_MAIN_ID;
            const mainNameWasChanged = saved?.branches?.some(branch => (
                String(branch?.id) === STORY_BRANCH_MAIN_ID && branch?.name !== '主线'
            ));
            if (!saved || mainNameWasChanged) {
                await saveStoryBranchesForCharacter(char, { activeBranchId, branches }, sessionId);
            }
            return { activeBranchId, branches };
        };

        const updateBranchCounts = (branch, messages) => {
            branch.floorCount = postprocessChatHistory(messages, { includeSystem: false }).length;
            branch.messageCount = messages.filter(message => ['user', 'assistant'].includes(message?.role)).length;
            branch.wordCount = getConversationBodyLength(messages);
        };

        const updateCurrentStoryBranchSummary = () => {
            const branch = storyBranches.value.find(item => item.id === activeStoryBranchId.value);
            if (!branch) return;
            branch.updatedAt = Date.now();
            branch.floorCount = chatRoundStats.value.floors;
            branch.messageCount = chatRoundStats.value.messageCount;
            branch.wordCount = conversationBodyLength.value;
            const session = storySessions.value.find(item => item.id === activeStorySessionId.value);
            if (session) session.updatedAt = branch.updatedAt;
        };

        const clearStoryBranchTransientContext = () => {
            lastContextMessages.value = [];
            lastTriggeredWorldInfos.value = [];
            resetActiveToolResultContext();
        };

        const saveCurrentStoryBranchState = async (switchEpoch = _characterSwitchEpoch) => {
            const char = currentCharacter.value;
            const storyScopeId = getCurrentStoryBranchScopeId();
            if (!char?.uuid || !storyScopeId) return true;
            const isCurrentRequest = () => switchEpoch === _characterSwitchEpoch
                && storyScopeId === getCurrentStoryBranchScopeId();
            if (retryingClassicMemoryId.value) {
                showToast('请等待当前总结记忆重试完成后再切换分支', 'warning');
                return false;
            }
            if (isConversationBusy.value) {
                stopGeneration();
                const stopped = await waitForConversationIdle();
                if (!stopped) {
                    showToast('正在停止生成，请稍后再切换', 'warning');
                    return false;
                }
            }
            if (!isCurrentRequest()) return false;
            abortConversationBackgroundWork();
            updateCurrentStoryBranchSummary();
            saveGlobalUiTemplateRuntimeForCharacter();
            if (!await saveChatHistoryNow(storyScopeId) || !isCurrentRequest()) return false;
            await saveClassicMemoriesNow(storyScopeId);
            if (!isCurrentRequest()) return false;
            await saveStoryBranchesAndRuntime(char);
            return isCurrentRequest();
        };

        const openStorySessionManager = async (index) => {
            if (storySessionSwitching.value || switchingCharacterIndex.value !== -1) return;
            if (Number.isInteger(index) && !await selectCharacter(index, false, { silent: true })) return;
            if (!currentCharacter.value) {
                showToast('请先选择角色卡', 'warning');
                return;
            }
            selectedStorySessionId.value = activeStorySessionId.value;
            showSessionNameEditor.value = false;
            showSessionManagerModal.value = true;
        };

        const quickNewSession = async (index) => {
            if (storySessionSwitching.value || switchingCharacterIndex.value !== -1 || isBatchDeleteMode.value) return;
            const target = characters.value[index];
            if (!target) return;
            const previous = currentCharacter.value;
            try {
                if (previous !== target && !await selectCharacter(index, false, { silent: true })) return;
                if (currentCharacter.value !== target || await createStorySession()) return;
            } catch (error) {
                showToast(`切换角色失败：${error.message || '请稍后重试'}`, 'error');
            }
            if (previous && previous !== target && currentCharacter.value === target) {
                const previousIndex = characters.value.indexOf(previous);
                if (previousIndex >= 0) {
                    try {
                        await selectCharacter(previousIndex, false, { silent: true });
                    } catch (error) {
                        showToast(`恢复原角色失败：${error.message || '请重新选择角色'}`, 'error');
                    }
                }
            }
        };

        const switchStorySession = async (sessionId, options = {}) => {
            const { closeModal = true, notify = true, lockOwned = false, alreadySaved = false } = options;
            const char = currentCharacter.value;
            const target = storySessions.value.find(session => session.id === sessionId);
            if (!char?.uuid || !target || (switchingConversation.value && !lockOwned)) return;
            if (sessionId === activeStorySessionId.value) {
                currentView.value = 'chat';
                showSessionManagerModal.value = false;
                return scrollChatToBottom();
            }
            clearPendingChatImages();
            clearPendingCardInteraction();
            if (!lockOwned) storySessionSwitching.value = true;
            try {
                if (!alreadySaved && !await saveCurrentStoryBranchState()) return;
                const branchState = await readStoryBranchesForCharacter(char, sessionId);
                const storyScopeId = getStoryBranchScopeIdForSession(char.uuid, sessionId, branchState.activeBranchId);
                const [loadedChatHistory, loadedMemories] = await Promise.all([
                    loadStoredChatHistory(char, null, storyScopeId),
                    readCharacterMemories(storyScopeId)
                ]);

                await saveStorySessionsForCharacter(char, { activeSessionId: sessionId });
                _isApplyingCharacterScopedData = true;
                activeStorySessionId.value = sessionId;
                activeStoryBranchId.value = branchState.activeBranchId;
                selectedStoryBranchId.value = branchState.activeBranchId;
                storyBranches.value = branchState.branches;
                resetChatRenderWindow();
                chatHistory.value = loadedChatHistory;
                resetMobileComposerCollapseState();
                classicMemories.value = loadedMemories.summaryMemories;
                _classicMemoriesLoaded = loadedMemories.summaryLoaded;
                loadGlobalUiTemplateRuntimeForCharacter(char);
                clearStoryBranchTransientContext();
                finishApplyingCharacterScopedData();
                currentView.value = 'chat';
                await scrollChatToBottom();
                selectedStorySessionId.value = sessionId;
                if (closeModal) showSessionManagerModal.value = false;
                if (notify) showToast(`已进入“${target.name}”`, 'success');
            } catch (error) {
                _isApplyingCharacterScopedData = false;
                console.error('Failed to switch story session:', error);
                if (lockOwned) throw error;
                showToast(`切换会话失败：${error.message || '当前会话已保留'}`, 'error');
            } finally {
                if (!lockOwned) storySessionSwitching.value = false;
            }
        };

        const createStorySession = async () => {
            const char = currentCharacter.value;
            if (!char?.uuid || switchingConversation.value) return;
            storySessionSwitching.value = true;
            const sessionId = generateUUID();
            let sessionScopeId = null;
            try {
                if (!await saveCurrentStoryBranchState()) return;
                let sessionNumber = 1;
                while (storySessions.value.some(session => session.name === `新会话 ${sessionNumber}`)) {
                    sessionNumber++;
                }
                const now = Date.now();
                const session = {
                    id: sessionId,
                    name: `新会话 ${sessionNumber}`,
                    createdAt: now,
                    updatedAt: now
                };
                sessionScopeId = getStorySessionScopeId(char.uuid, sessionId);
                const branches = normalizeStoryBranches(char, { branches: [] });
                const initialHistory = createInitialChatHistory(char);
                await Promise.all([
                    setScopedStoredValue('chat', sessionScopeId, cloneForStorage(initialHistory), { clone: false }),
                    setScopedStoredValue('classic_memories', sessionScopeId, [], { clone: false }),
                    setScopedStoredValue('branches', sessionScopeId, {
                        version: 1,
                        activeBranchId: STORY_BRANCH_MAIN_ID,
                        branches: cloneForStorage(branches)
                    }, { clone: false })
                ]);
                getUiTemplatesForRuntime(char).forEach(template => {
                    if (!template.runtimeByCharacter || typeof template.runtimeByCharacter !== 'object') {
                        template.runtimeByCharacter = {};
                    }
                    template.runtimeByCharacter[sessionScopeId] = {
                        variableState: cloneForStorage(template.initialVariableState || {}),
                        changeLog: []
                    };
                });
                await setStoredValue('global_ui_templates', globalUiTemplates.value);
                storySessions.value.push(session);
                await switchStorySession(sessionId, { notify: false, lockOwned: true, alreadySaved: true });
                selectedStorySessionId.value = sessionId;
                showSessionManagerModal.value = false;
                showToast(`已创建并进入“${session.name}”`, 'success');
                return true;
            } catch (error) {
                if (activeStorySessionId.value === sessionId) {
                    showToast('会话已保存，显示失败，请刷新页面', 'error');
                    return true;
                }
                storySessions.value = storySessions.value.filter(session => session.id !== sessionId);
                if (sessionScopeId) {
                    getUiTemplatesForRuntime(char).forEach(template => {
                        if (template.runtimeByCharacter) delete template.runtimeByCharacter[sessionScopeId];
                    });
                    await Promise.allSettled([
                        deleteScopedStoredValue('chat', sessionScopeId),
                        deleteScopedStoredValue('classic_memories', sessionScopeId),
                        deleteScopedStoredValue('branches', sessionScopeId),
                        setStoredValue('global_ui_templates', globalUiTemplates.value)
                    ]);
                }
                console.error('Failed to create story session:', error);
                showToast(`创建会话失败：${error.message || '请稍后重试'}`, 'error');
            } finally {
                storySessionSwitching.value = false;
            }
        };

        const openStorySessionNameEditor = () => {
            const session = storySessions.value.find(item => item.id === selectedStorySessionId.value);
            if (!session || session.id === STORY_SESSION_MAIN_ID) {
                showToast('主会话名称不能修改', 'warning');
                return;
            }
            sessionNameDraft.value = session.name;
            showSessionNameEditor.value = true;
        };

        const saveStorySessionName = async () => {
            const session = storySessions.value.find(item => item.id === selectedStorySessionId.value);
            const name = sessionNameDraft.value.trim();
            if (!session || session.id === STORY_SESSION_MAIN_ID) return;
            if (!name) {
                showToast('会话名称不能为空', 'warning');
                return;
            }
            if (storySessionSwitching.value) return;
            storySessionSwitching.value = true;
            const previous = { ...session };
            session.name = name.slice(0, 30);
            session.updatedAt = Date.now();
            try {
                await saveStorySessionsForCharacter(currentCharacter.value, {
                    activeSessionId: activeStorySessionId.value,
                    sessions: storySessions.value
                });
                showSessionNameEditor.value = false;
                showToast('会话名称已更新', 'success');
            } catch (error) {
                Object.assign(session, previous);
                console.error('Failed to rename story session:', error);
                showToast(`修改会话名称失败：${error.message || '请稍后重试'}`, 'error');
            } finally {
                storySessionSwitching.value = false;
            }
        };

        const deleteSelectedStorySession = () => {
            const target = storySessions.value.find(session => session.id === selectedStorySessionId.value);
            const char = currentCharacter.value;
            if (!target || target.id === STORY_SESSION_MAIN_ID || !char?.uuid || storySessionSwitching.value) return;
            confirmAction(
                `确定删除“${target.name}”及其中的聊天、剧情分支、记忆和变量记录吗？此操作无法撤销。`,
                async () => {
                    storySessionSwitching.value = true;
                    try {
                        if (target.id === activeStorySessionId.value) {
                            await switchStorySession(STORY_SESSION_MAIN_ID, {
                                closeModal: false,
                                notify: false,
                                lockOwned: true
                            });
                            if (activeStorySessionId.value !== STORY_SESSION_MAIN_ID) {
                                throw new Error('无法切回主会话');
                            }
                        }
                        const sessionScopeId = getStorySessionScopeId(char.uuid, target.id);
                        const branchState = await readStoryBranchesForCharacter(char, target.id);
                        const branchScopes = branchState.branches.map(branch => (
                            getStoryBranchScopeIdForSession(char.uuid, target.id, branch.id)
                        ));
                        const remaining = storySessions.value.filter(session => session.id !== target.id);
                        await saveStorySessionsForCharacter(char, { sessions: remaining });
                        storySessions.value = remaining;
                        selectedStorySessionId.value = activeStorySessionId.value;
                        await Promise.all([
                            ...branchScopes.flatMap(scopeId => [
                                deleteScopedStoredValue('chat', scopeId),
                                deleteScopedStoredValue('classic_memories', scopeId)
                            ]),
                            deleteScopedStoredValue('branches', sessionScopeId)
                        ]);
                        getUiTemplatesForRuntime(char).forEach(template => {
                            if (!template.runtimeByCharacter) return;
                            branchScopes.forEach(scopeId => delete template.runtimeByCharacter[scopeId]);
                        });
                        await setStoredValue('global_ui_templates', globalUiTemplates.value);
                        await saveCharactersNow();
                        showToast(`已删除“${target.name}”`, 'success');
                    } catch (error) {
                        console.error('Failed to delete story session:', error);
                        showToast(`删除会话失败：${error.message || '请稍后重试'}`, 'error');
                    } finally {
                        storySessionSwitching.value = false;
                    }
                }
            );
        };

        const selectStoryBranchNode = (branchId) => {
            if (!storyBranches.value.some(branch => branch.id === branchId)) return;
            selectedStoryBranchId.value = branchId;
        };

        const openStoryBranchNameEditor = () => {
            const target = storyBranches.value.find(branch => branch.id === selectedStoryBranchId.value);
            if (!target || storyBranchSwitching.value) return;
            if (target.id === STORY_BRANCH_MAIN_ID) {
                showToast('主线名称不可修改', 'warning');
                return;
            }
            storyBranchNameDraft.value = target.name;
            showStoryBranchNameEditor.value = true;
        };

        const saveStoryBranchName = async () => {
            const target = storyBranches.value.find(branch => branch.id === selectedStoryBranchId.value);
            const name = storyBranchNameDraft.value.trim().replace(/\s+/g, ' ').slice(0, 30);
            if (!target || storyBranchSwitching.value) return;
            if (target.id === STORY_BRANCH_MAIN_ID) {
                showStoryBranchNameEditor.value = false;
                showToast('主线名称不可修改', 'warning');
                return;
            }
            if (!name) {
                showToast('分支名称不能为空', 'warning');
                return;
            }
            if (name === target.name) {
                showStoryBranchNameEditor.value = false;
                return;
            }
            const previousName = target.name;
            const previousUpdatedAt = target.updatedAt;
            storyBranchSwitching.value = true;
            try {
                target.name = name;
                target.updatedAt = Date.now();
                await saveStoryBranchesForCharacter();
                showStoryBranchNameEditor.value = false;
                showToast(`已将“${previousName}”改名为“${name}”`, 'success');
            } catch (error) {
                target.name = previousName;
                target.updatedAt = previousUpdatedAt;
                console.error('Failed to rename story branch:', error);
                showToast(`修改分支名称失败：${error.message || '请稍后重试'}`, 'error');
            } finally {
                storyBranchSwitching.value = false;
            }
        };

        const deleteSelectedStoryBranch = () => {
            const target = storyBranches.value.find(branch => branch.id === selectedStoryBranchId.value);
            const char = currentCharacter.value;
            if (!target || !char?.uuid) return;
            if (!selectedStoryRouteCanDelete.value) {
                showToast('请选择需要删除的分支，主线不能删除', 'warning');
                return;
            }
            const parentId = storyBranches.value.some(branch => branch.id === target.parentId)
                ? target.parentId
                : STORY_BRANCH_MAIN_ID;
            const parent = storyBranches.value.find(branch => branch.id === parentId);
            const hasChildren = storyBranches.value.some(branch => branch.parentId === target.id);
            confirmAction(
                `确定要删除“${target.name}”吗？${hasChildren ? `下级分支会顺延到“${parent?.name || '主线'}”下，` : ''}该分支的聊天、记忆和 UI 状态会被删除，此操作无法撤销。`,
                async () => {
                    try {
                        if (target.id === activeStoryBranchId.value) {
                            await switchStoryBranch(parentId, { closeModal: false, notify: false });
                            if (activeStoryBranchId.value !== parentId) {
                                throw new Error(`无法切换到“${parent?.name || '主线'}”`);
                            }
                        }
                        storyBranchSwitching.value = true;
                        if (!getMainDb()) await initDB();
                        const scopeId = getStoryBranchScopeId(char.uuid, target.id);
                        await Promise.all([
                            deleteScopedStoredValue('chat', scopeId),
                            deleteScopedStoredValue('classic_memories', scopeId)
                        ]);
                        getUiTemplatesForRuntime(char).forEach(template => {
                            if (!template.runtimeByCharacter) return;
                            delete template.runtimeByCharacter[scopeId];
                        });
                        storyBranches.value.forEach(branch => {
                            if (branch.parentId === target.id) branch.parentId = parentId;
                        });
                        storyBranches.value = storyBranches.value.filter(branch => branch.id !== target.id);
                        selectedStoryBranchId.value = parentId;
                        await saveStoryBranchesAndRuntime(char);
                        showToast(`已删除“${target.name}”${hasChildren ? '，下级分支已顺延保留' : ''}`, 'success');
                    } catch (error) {
                        console.error('Failed to delete story branch:', error);
                        showToast(`删除分支失败：${error.message || '请稍后重试'}`, 'error');
                    } finally {
                        storyBranchSwitching.value = false;
                    }
                }
            );
        };

        const createStoryBranch = async (forkMessageIndex = null) => {
            const char = currentCharacter.value;
            if (!char?.uuid || storyBranchSwitching.value) return;
            const forkFromMessage = Number.isInteger(forkMessageIndex);
            const forkMessage = forkFromMessage ? chatHistory.value[forkMessageIndex] : null;
            if (forkFromMessage && forkMessage?.role !== 'assistant') return;
            const forkMessageId = forkMessage?.id;
            const parent = forkFromMessage
                ? currentStoryBranch.value
                : storyBranches.value.find(branch => branch.id === selectedStoryBranchId.value)
                || currentStoryBranch.value;
            if (!parent) return;
            storyBranchSwitching.value = true;
            let createdBranch = null;
            const previousState = {
                activeId: activeStoryBranchId.value,
                chatHistory: chatHistory.value,
                classicMemories: classicMemories.value
            };
            try {
                if (!await saveCurrentStoryBranchState()) return;
                const parentId = parent.id;
                const parentScopeId = getStoryBranchScopeId(char.uuid, parentId);
                const branchId = generateUUID();
                const branchScopeId = getStoryBranchScopeId(char.uuid, branchId);
                createdBranch = { branchId, branchScopeId, parentId };
                const branchNumber = storyBranches.value.filter(branch => branch.id !== STORY_BRANCH_MAIN_ID).length + 1;
                const branchName = `分支 ${branchNumber}`;
                const now = Date.now();
                const [loadedChatHistory, sourceClassicMemories] = await Promise.all([
                    loadStoredChatHistory(char, null, parentScopeId),
                    getScopedStoredValue('classic_memories', parentScopeId)
                ]);
                const storedClassicMemories = Array.isArray(sourceClassicMemories) ? sourceClassicMemories : [];
                let sourceChatHistory = loadedChatHistory;
                if (forkFromMessage) {
                    const sourceIndex = forkMessageId
                        ? loadedChatHistory.findIndex(message => message?.id === forkMessageId)
                        : forkMessageIndex;
                    if (sourceIndex < 0 || loadedChatHistory[sourceIndex]?.role !== 'assistant') {
                        throw new Error('目标消息已发生变化，请重试');
                    }
                    sourceChatHistory = loadedChatHistory.slice(0, sourceIndex + 1);
                }
                const { floors: floorCount, messageCount, turns: forkTurn } = getChatStats(sourceChatHistory);
                const branchClassicMemories = forkFromMessage
                    ? trimClassicMemoriesToTurn(storedClassicMemories, forkTurn) : storedClassicMemories;
                const wordCount = getConversationBodyLength(sourceChatHistory);

                await setScopedStoredValue('chat', branchScopeId, sourceChatHistory, { clone: false });
                await setScopedStoredValue('classic_memories', branchScopeId, branchClassicMemories, { clone: false });

                getUiTemplatesForRuntime(char).forEach(template => {
                    if (!template.runtimeByCharacter || typeof template.runtimeByCharacter !== 'object') {
                        template.runtimeByCharacter = {};
                    }
                    const sourceRuntime = template.runtimeByCharacter[parentScopeId] || {
                        variableState: template.variableState || template.initialVariableState || {},
                        changeLog: template.changeLog || []
                    };
                    if (forkFromMessage) {
                        const changeLog = Array.isArray(sourceRuntime.changeLog) ? sourceRuntime.changeLog : [];
                        template.runtimeByCharacter[branchScopeId] = {
                            variableState: buildUiTemplateStateAtTurn({ ...template, changeLog }, forkTurn),
                            changeLog: cloneForStorage(changeLog.filter(log => Number(log?.turn || 0) <= forkTurn))
                        };
                    } else {
                        template.runtimeByCharacter[branchScopeId] = cloneForStorage(sourceRuntime);
                    }
                });

                storyBranches.value.push({
                    id: branchId,
                    name: branchName,
                    parentId,
                    createdAt: now,
                    updatedAt: now,
                    forkFloor: floorCount,
                    floorCount,
                    messageCount,
                    wordCount
                });
                activeStoryBranchId.value = branchId;
                await saveStoryBranchesAndRuntime(char);
                loadGlobalUiTemplateRuntimeForCharacter(char);
                _isApplyingCharacterScopedData = true;
                resetChatRenderWindow();
                chatHistory.value = sourceChatHistory;
                resetMobileComposerCollapseState();
                classicMemories.value = numberClassicMemories(prepareClassicMemoriesForRuntime(branchClassicMemories));
                _classicMemoriesLoaded = true;
                clearStoryBranchTransientContext();
                finishApplyingCharacterScopedData();
                selectedStoryBranchId.value = branchId;
                showToast(`已创建并进入“${branchName}”`, 'success');
            } catch (error) {
                _isApplyingCharacterScopedData = false;
                if (createdBranch) {
                    storyBranches.value = storyBranches.value.filter(branch => branch.id !== createdBranch.branchId);
                    activeStoryBranchId.value = previousState.activeId;
                    chatHistory.value = previousState.chatHistory;
                    classicMemories.value = previousState.classicMemories;
                    getUiTemplatesForRuntime(char).forEach(template => {
                        if (template.runtimeByCharacter) delete template.runtimeByCharacter[createdBranch.branchScopeId];
                    });
                    loadGlobalUiTemplateRuntimeForCharacter(char);
                    await Promise.allSettled([
                        deleteScopedStoredValue('chat', createdBranch.branchScopeId),
                        deleteScopedStoredValue('classic_memories', createdBranch.branchScopeId),
                        saveStoryBranchesForCharacter(char),
                        saveMemorySettingsNow(),
                        setStoredValue('global_ui_templates', globalUiTemplates.value),
                        saveCharactersNow()
                    ]);
                }
                console.error('Failed to create story branch:', error);
                showToast(`创建分支失败：${error.message || '请稍后重试'}`, 'error');
            } finally {
                storyBranchSwitching.value = false;
            }
        };

        const switchStoryBranch = async (branchId, options = {}) => {
            const { closeModal = true, notify = true } = options;
            const char = currentCharacter.value;
            const target = storyBranches.value.find(branch => branch.id === branchId);
            if (!char?.uuid || !target || branchId === activeStoryBranchId.value || storyBranchSwitching.value) return;
            clearPendingChatImages();
            clearPendingCardInteraction();
            storyBranchSwitching.value = true;
            try {
                if (!await saveCurrentStoryBranchState()) return;
                const targetScopeId = getStoryBranchScopeId(char.uuid, branchId);
                const [loadedChatHistory, savedClassicMemories] = await Promise.all([
                    loadStoredChatHistory(char, null, targetScopeId),
                    getScopedStoredValue('classic_memories', targetScopeId, { track: true })
                ]);

                _isApplyingCharacterScopedData = true;
                activeStoryBranchId.value = branchId;
                resetChatRenderWindow();
                chatHistory.value = loadedChatHistory;
                resetMobileComposerCollapseState();
                classicMemories.value = numberClassicMemories(prepareClassicMemoriesForRuntime(savedClassicMemories));
                _classicMemoriesLoaded = true;
                loadGlobalUiTemplateRuntimeForCharacter(char);
                clearStoryBranchTransientContext();
                updateCurrentStoryBranchSummary();
                finishApplyingCharacterScopedData();
                await saveStoryBranchesForCharacter(char);
                currentView.value = 'chat';
                await scrollChatToBottom();
                selectedStoryBranchId.value = branchId;
                if (closeModal) showStoryBranchModal.value = false;
                if (notify) showToast(`已进入“${target.name}”`, 'success');
            } catch (error) {
                _isApplyingCharacterScopedData = false;
                console.error('Failed to switch story branch:', error);
                showToast(`切换分支失败：${error.message || '原分支未被覆盖'}`, 'error');
            } finally {
                storyBranchSwitching.value = false;
            }
        };

        const openStoryBranchModal = () => {
            if (!currentCharacter.value) {
                showToast('请先选择角色卡', 'warning');
                return;
            }
            selectedStoryBranchId.value = activeStoryBranchId.value;
            storyRouteDragState = null;
            storyRouteMapDragging.value = false;
            suppressStoryRouteNodeClick = false;
            showStoryBranchModal.value = true;
        };

        const readCharacterMemories = async (characterId, errorContext = '') => {
            let summaryMemories = [];
            let summaryLoaded = false;
            try {
                const savedMemories = await getScopedStoredValue('classic_memories', characterId, { track: true });
                summaryMemories = numberClassicMemories(prepareClassicMemoriesForRuntime(savedMemories));
                summaryLoaded = true;
            } catch (error) {
                console.error(`Error loading classic memories${errorContext}:`, error);
            }
            return { summaryMemories, summaryLoaded };
        };

        const loadCharacterMemories = async (characterId, errorContext = '') => {
            const loadEpoch = _characterSwitchEpoch;
            _classicMemoriesLoaded = false;
            const loaded = await readCharacterMemories(characterId, errorContext);
            if (loadEpoch !== _characterSwitchEpoch || getCurrentStoryBranchScopeId() !== characterId) {
                return;
            }
            classicMemories.value = loaded.summaryMemories;
            _classicMemoriesLoaded = loaded.summaryLoaded;
        };

        const selectCharacter = async (index, isNewImport = false, { silent = false } = {}) => {
            if (storySessionSwitching.value) return false;
            if (!_initComplete) return false;
            const char = characters.value[index];
            if (!char) {
                showToast('角色不存在，无法读取聊天记录', 'error');
                return;
            }
            if (!isNewImport && currentCharacterIndex.value === index) {
                if (!silent) {
                    currentView.value = 'chat';
                    await scrollChatToBottom();
                }
                return true;
            }
            clearPendingChatImages();
            clearPendingCardInteraction();
            const switchEpoch = ++_characterSwitchEpoch;
            const isLatestSwitch = () => switchEpoch === _characterSwitchEpoch;
            switchingCharacterIndex.value = index;
            try {
            await _characterSwitchSavePromise;
            if (!isLatestSwitch()) return;

            const previousCharacterIndex = currentCharacterIndex.value;
            if (previousCharacterIndex !== -1 && !await saveCurrentStoryBranchState(switchEpoch)) return;
            if (!isLatestSwitch()) return;

            let sessionState;
            let branchState;
            let loadedChatHistory;
            let loadedMemories;
            try {
                if (!char.uuid) {
                    char.uuid = generateUUID();
                    await saveCharactersNow();
                    if (!isLatestSwitch()) return;
                }
                sessionState = await readStorySessionsForCharacter(char);
                branchState = await readStoryBranchesForCharacter(char, sessionState.activeSessionId);
                if (!isLatestSwitch()) return;
                const storyScopeId = getStoryBranchScopeIdForSession(
                    char.uuid,
                    sessionState.activeSessionId,
                    branchState.activeBranchId
                );
                [loadedChatHistory, loadedMemories] = await Promise.all([
                    loadStoredChatHistory(char, index, storyScopeId),
                    readCharacterMemories(storyScopeId)
                ]);
                if (!isLatestSwitch()) return;
            } catch (error) {
                if (!isLatestSwitch()) return;
                console.error('Error loading chat history:', error);
                showToast('聊天记录读取失败，已保留当前会话且不会覆盖原记录，请稍后重试', 'error', 5000);
                return;
            }

            _isApplyingCharacterScopedData = true;
            currentCharacterIndex.value = index;
            storySessions.value = sessionState.sessions;
            activeStorySessionId.value = sessionState.activeSessionId;
            selectedStorySessionId.value = sessionState.activeSessionId;
            storyBranches.value = branchState.branches;
            activeStoryBranchId.value = branchState.activeBranchId;
            selectedStoryBranchId.value = branchState.activeBranchId;
            resetChatRenderWindow();
            if (previousCharacterIndex !== index) {
                loadGlobalUiTemplateRuntimeForCharacter(char);
            }
            chatHistory.value = loadedChatHistory;
            resetMobileComposerCollapseState();
            classicMemories.value = loadedMemories.summaryMemories;
            _classicMemoriesLoaded = loadedMemories.summaryLoaded;

            // Load Character Specific Data
            applyCharacterScopedResources(char);
            clearStoryBranchTransientContext();
            finishApplyingCharacterScopedData();

            if (char.recentGenerationTimes) {
                recentGenerationTimes.value = JSON.parse(JSON.stringify(char.recentGenerationTimes));
            } else {
                recentGenerationTimes.value = [];
            }

            // Enforce special rules (Nai画图正则 & 自动生图)
            enforceSpecialRules();

            if (!silent) {
                currentView.value = 'chat';
                await scrollChatToBottom();
                if (!isLatestSwitch()) return;
                showToast(`已切换到角色: ${char.name}`, 'success');

                // 弹出自动生图询问 (仅在导入新卡时)
                if (isNewImport) showAutoImageGenModal.value = true;
            }

            // A failed preference write must not reject every subsequent character switch.
            _characterSwitchSavePromise = setStoredValue('last_active_char', index).catch(() => false);
            if (!await _characterSwitchSavePromise && isLatestSwitch()) {
                showToast('已切换角色，但未能记住本次选择，刷新后请重新选择', 'warning');
            }
            return isLatestSwitch();
            } finally {
                if (isLatestSwitch()) switchingCharacterIndex.value = -1;
            }
        };

        const handleAvatarUpload = (event) => {
            const file = event.target.files[0];
            if (file) {
                const reader = new FileReader();
                reader.onload = async (e) => {
                    try {
                        editingCharacter.data.avatar = await compressImage(e.target.result, 400, 0.8);
                    } catch (err) {
                        editingCharacter.data.avatar = e.target.result;
                    }
                };
                reader.readAsDataURL(file);
            }
        };

        // Import/Export Logic

        const normalizeWorldInfoEntry = (entry) => (
            cardUtils.normalizeWorldInfoEntry(entry, { systemNames: systemWorldInfoNames })
        );

        const toWorldInfoExportEntry = (entry) => {
            const normalized = normalizeWorldInfoEntry(entry);
            return cardUtils.toWorldInfoExportEntry(normalized);
        };

        const getCombinedWorldInfo = (char) => {
            const characterEntries = Array.isArray(char.worldInfo)
                ? JSON.parse(JSON.stringify(char.worldInfo))
                    .map(entry => normalizeWorldInfoEntry({ ...entry, scope: 'character' }))
                    .filter(entry => entry.scope !== 'global')
                : [];
            return [
                ...JSON.parse(JSON.stringify(globalWorldInfo.value))
                    .map(entry => normalizeWorldInfoEntry({ ...entry, scope: 'global' })),
                ...characterEntries
            ];
        };

        const applyCharacterScopedResources = (char) => {
            worldInfo.value = getCombinedWorldInfo(char);
            combineRegexScriptsForCharacter(char);
        };

        const syncWorldInfoToCurrentCharacter = () => {
            const char = characters.value[currentCharacterIndex.value];
            if (char) char.worldInfo = JSON.parse(JSON.stringify(worldInfo.value));
        };

        const parseWorldInfoKeysText = cardUtils.parseWorldInfoKeysText;

        const setWorldInfoKeysText = (keys = []) => {
            worldInfoKeysText.value = (Array.isArray(keys) ? keys : [])
                .map(key => String(key || '').trim())
                .filter(Boolean)
                .join(', ');
        };

        const updateEditingWorldInfoKeys = (text) => {
            worldInfoKeysText.value = String(text || '');
            editingWorldInfo.data.keys = parseWorldInfoKeysText(worldInfoKeysText.value, editingWorldInfo.data.useRegex);
        };

        const importCharacterData = async (rawData, avatarUrl, { askImageGeneration = true, activate = true } = {}) => {
            const imported = cardUtils.parseImportedCharacterCard(rawData);
            const char = {
                name: imported.name,
                description: imported.description,
                ...cardUtils.greetingFields(imported),
                ...cardUtils.dialogueFields(imported),
                avatar: avatarUrl || defaultAvatar,
                personality: imported.personality,
                creator_notes: imported.creator_notes,
                extensions: imported.extensions,
                worldInfo: imported.worldInfoEntries
                    .map(entry => normalizeWorldInfoEntry({ ...entry, scope: 'character' }))
                    .filter(entry => entry.scope !== 'global'),
                regexScripts: imported.regexScripts
                    .map(script => cardUtils.normalizeImportedRegexScript(
                        { ...script, scope: 'character' },
                        { fallbackScope: 'character', systemNames: systemRegexNames }
                    ))
                    .filter(script => script.scope !== 'global'),
                uiTemplates: imported.uiTemplates.map(template => normalizeUiTemplate({
                    ...sanitizeUiTemplateImportEntry(template),
                    id: generateUUID(),
                    scope: 'character'
                })),
                recentGenerationTimes: [],
                uuid: generateUUID(),
                createdAt: Date.now()
            };

            characters.value.push(char);
            try {
                await saveCharactersNow();
            } catch (error) {
                const index = characters.value.findIndex(item => item.uuid === char.uuid);
                if (index >= 0) characters.value.splice(index, 1);
                throw error;
            }

            if (!activate) return char;
            showAddCharacterMenu.value = false;
            if (currentView.value === 'characters' && useCharacterDeck.value) {
                characterSearchQuery.value = '';
                await nextTick();
                await characterDeck.value?.revealImportedCard(char.uuid);
            }
            const newCharacterIndex = characters.value.findIndex(item => item.uuid === char.uuid);
            await selectCharacter(newCharacterIndex, askImageGeneration);
            return char;
        };

        const importCharacter = async (event) => {
            const file = event.target.files[0];
            if (!file) return;

            showAddCharacterMenu.value = false;

            // Reset file input
            event.target.value = '';

            if (file.name.toLowerCase().endsWith('.jsonl')) {
                const char = currentCharacter.value;
                const scopeId = getCurrentStoryBranchScopeId();
                let ownsLock = false;
                const checkImportScope = () => {
                    if (currentCharacter.value !== char || getCurrentStoryBranchScopeId() !== scopeId
                        || switchingCharacterIndex.value !== -1 || (storySessionSwitching.value && !ownsLock)) {
                        throw new Error('当前会话已切换，请重新导入');
                    }
                };
                const commitImport = async (chatByBranch, branches, activeBranchId) => {
                    await window.rebindTavernBooks(char, chatByBranch.values());
                    checkImportScope();
                    ownsLock = storySessionSwitching.value = true;
                    if (!await stopCurrentCharacterWork()) return false;
                    checkImportScope();
                    // Do not queue an autosave of the old history behind the incoming snapshot.
                    importingChatScope = scopeId;
                    const writes = [...chatByBranch].map(([id, messages]) =>
                        [`chat_${getStoryBranchScopeId(char.uuid, id)}`, messages]);
                    writes.push([`branches_${getCurrentStorySessionScopeId(char.uuid)}`, {
                        version: 1, activeBranchId, branches: cloneForStorage(branches)
                    }]);
                    await commitBackup(writes);
                    checkImportScope();
                    return true;
                };
                const reader = new FileReader();
                reader.onload = async (e) => {
                    try {
                        const records = String(e.target.result || '')
                            .split(/\r?\n/)
                            .filter(line => line.trim())
                            .map(line => JSON.parse(line));
                        if (!records.length) throw new Error('文件中没有有效的聊天记录');
                        if (!char) {
                            showToast('请先选择一个角色才能导入聊天记录', 'warning');
                            return;
                        }
                        if (!char.uuid) throw new Error('当前角色缺少有效标识');
                        checkImportScope();

                        if (records[0]?.type === STORY_BRANCH_CHAT_EXPORT_TYPE) {
                            const manifest = records[0];
                            if (Number(manifest.version) !== STORY_BRANCH_CHAT_EXPORT_VERSION) {
                                throw new Error(`不支持的分支聊天版本：${manifest.version}`);
                            }
                            if (!Array.isArray(manifest.branches) || !manifest.branches.length) {
                                throw new Error('文件中没有分支信息');
                            }

                            const chatByBranch = new Map();
                            records.slice(1).forEach(record => {
                                const branchId = String(record?.branchId || '').trim();
                                if (!branchId || !Array.isArray(record?.messages)) {
                                    throw new Error('分支聊天数据不完整');
                                }
                                if (record.messages.some(message => !message || typeof message !== 'object' || Array.isArray(message))) {
                                    throw new Error(`分支“${branchId}”包含无效消息`);
                                }
                                if (chatByBranch.has(branchId)) throw new Error(`分支“${branchId}”重复`);
                                chatByBranch.set(branchId, cloneForStorage(record.messages));
                            });

                            const importedBranches = normalizeStoryBranches(char, { branches: manifest.branches });
                            importedBranches.forEach(branch => {
                                if (!chatByBranch.has(branch.id)) throw new Error(`缺少分支“${branch.name}”的聊天记录`);
                                updateBranchCounts(branch, chatByBranch.get(branch.id));
                            });
                            const importedIds = new Set(importedBranches.map(branch => branch.id));
                            if ([...chatByBranch.keys()].some(branchId => !importedIds.has(branchId))) {
                                throw new Error('聊天记录中包含未知分支');
                            }
                            const importedActiveId = importedIds.has(String(manifest.activeBranchId))
                                ? String(manifest.activeBranchId)
                                : STORY_BRANCH_MAIN_ID;

                            if (!await commitImport(chatByBranch, importedBranches, importedActiveId)) return;
                            _isApplyingCharacterScopedData = true;
                            storyBranches.value = importedBranches;
                            activeStoryBranchId.value = importedActiveId;
                            selectedStoryBranchId.value = importedActiveId;
                            resetChatRenderWindow();
                            const activeChat = chatByBranch.get(importedActiveId);
                            chatHistory.value = activeChat.length
                                ? prepareLoadedChatHistoryForDisplay(activeChat)
                                : createInitialChatHistory(char);
                            resetMobileComposerCollapseState();
                            await loadCharacterMemories(getStoryBranchScopeId(char.uuid, importedActiveId), ' during branch chat import');
                            loadGlobalUiTemplateRuntimeForCharacter(char);
                            clearStoryBranchTransientContext();
                            finishApplyingCharacterScopedData();
                            currentView.value = 'chat';
                            await scrollChatToBottom();

                            const messageCount = [...chatByBranch.values()].reduce((sum, messages) => sum + messages.length, 0);
                            showToast(`成功导入 ${importedBranches.length} 个分支，共 ${messageCount} 条聊天记录`, 'success');
                            return;
                        }

                        if (records.some(message => !message || typeof message !== 'object' || Array.isArray(message))) {
                            throw new Error('聊天记录包含无效消息');
                        }
                        const importedChat = cloneForStorage(records);
                        const id = activeStoryBranchId.value;
                        const branches = cloneForStorage(storyBranches.value);
                        const branch = branches.find(entry => entry.id === id);
                        if (!branch) throw new Error('当前分支不存在');
                        branch.updatedAt = Date.now();
                        updateBranchCounts(branch, importedChat);
                        if (!await commitImport(new Map([[id, importedChat]]), branches, id)) return;
                        _isApplyingCharacterScopedData = true;
                        resetChatRenderWindow();
                        chatHistory.value = prepareLoadedChatHistoryForDisplay(importedChat);
                        resetMobileComposerCollapseState();
                        storyBranches.value = branches;
                        const session = storySessions.value.find(item => item.id === activeStorySessionId.value);
                        if (session) session.updatedAt = branch.updatedAt;
                        clearStoryBranchTransientContext();
                        finishApplyingCharacterScopedData();
                        showToast(`成功为 ${char.name} 导入 ${importedChat.length} 条聊天记录`, 'success');
                    } catch (err) {
                        if (ownsLock) _isApplyingCharacterScopedData = false;
                        console.error('Chat import error:', err);
                        showToast('聊天记录导入失败: ' + err.message, 'error');
                    } finally {
                        if (ownsLock) {
                            importingChatScope = null;
                            storySessionSwitching.value = false;
                        }
                    }
                };
                reader.readAsText(file);
                return;
            }

            try {
                const { data, avatarUrl } = await cardUtils.readCharacterCardFile(file);
                await importCharacterData(data, avatarUrl);
            } catch (err) {
                showToast(err.message || '角色卡导入失败', 'error', 4000);
            }
        };

        // Export avatar/image fields without credential-bearing URLs (token=, signed query, /generate? URLs).
        const sanitizeExportedAvatar = value => {
            if (typeof value !== 'string' || !value) return value || '';
            if (/^data:image\//i.test(value)) return value;
            if (/([?&](?:token|key|api_?key|auth|secret|signature)=)|\/generate\?/i.test(value)) return '';
            try {
                const url = new URL(value);
                if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
                url.username = '';
                url.password = '';
                for (const key of [...url.searchParams.keys()]) {
                    if (/token|key|auth|secret|password|sign/i.test(key)) return '';
                }
                return url.href;
            } catch (_) {
                return '';
            }
        };
        const buildCharacterExportData = (char) => {
            const card = cardUtils.buildCharacterCardData(char, {
                worldInfoMapper: (entry) => toWorldInfoExportEntry({ ...entry, scope: 'character' }),
                uiTemplateMapper: (template) => toUiTemplateExportEntry({ ...template, scope: 'character' }),
                regexScriptMapper: (script) => toRegexExportEntry({ ...script, scope: 'character' }, 'character')
            });
            for (const bag of [card, card?.data, card?.data?.extensions, card?.extensions]) {
                if (!bag || typeof bag !== 'object') continue;
                for (const field of ['avatar', 'avatar_url', 'image']) {
                    if (typeof bag[field] === 'string') bag[field] = sanitizeExportedAvatar(bag[field]);
                }
            }
            return card;
        };

        const exportCharacterJson = async (index) => {
            const char = characters.value[index];
            if (!char) return;

            try {
                const v2Data = buildCharacterExportData(char);
                const blob = new Blob([JSON.stringify(v2Data, null, 2)], { type: 'application/json' });
                const result = await cardUtils.downloadBlob(blob, (char.name || 'character') + '.json');
                showToast(
                    result?.displayPath
                        ? `角色卡 JSON 已保存到 ${result.displayPath}`
                        : '角色卡 JSON 导出成功',
                    'success'
                );
            } catch (e) {
                console.error('JSON export error:', e);
                showToast('JSON 导出失败: ' + e.message, 'error');
            }
        };

        const exportCharacterChat = async (index) => {
            const char = characters.value[index];
            if (!char) return;

            try {
                // Bind the live branch before any await; the user may switch while another branch loads.
                const active = currentCharacter.value === char ? {
                    sessionId: activeStorySessionId.value,
                    branchId: activeStoryBranchId.value,
                    branches: cloneForStorage(storyBranches.value),
                    // Rebinding portable books must never mutate the live session.
                    history: chatHistory.value.map(msg => msg?.tavernBook
                        ? { ...msg, tavernBook: { ...msg.tavernBook } } : msg)
                } : null;
                if (active) await flushPendingChatHistorySave();
                const sessionId = active?.sessionId ?? (await readStorySessionsForCharacter(char)).activeSessionId;
                const sessionScopeId = getStorySessionScopeId(char.uuid, sessionId);
                const savedBranches = !active && char.uuid ? await getScopedStoredValue('branches', sessionScopeId) : null;
                const branches = active?.branches ?? normalizeStoryBranches(char, savedBranches);
                const activeBranchId = active?.branchId ?? String(savedBranches?.activeBranchId || STORY_BRANCH_MAIN_ID);

                const branchChats = await Promise.all(branches.map(async branch => {
                    let messages;
                    if (active && branch.id === activeBranchId) {
                        messages = active.history;
                    } else if (char.uuid) {
                        messages = await getScopedStoredValue(
                            'chat',
                            getStoryBranchScopeIdForSession(char.uuid, sessionId, branch.id)
                        );
                    }
                    if (messages === undefined && sessionId === STORY_SESSION_MAIN_ID && branch.id === STORY_BRANCH_MAIN_ID) {
                        messages = await getScopedStoredValue('chat', index);
                    }
                    return {
                        branchId: branch.id,
                        messages: Array.isArray(messages) ? messages : []
                    };
                }));
                const totalMessages = branchChats.reduce((sum, branch) => sum + branch.messages.length, 0);
                if (!totalMessages) {
                    showToast('当前角色没有可导出的聊天记录', 'warning');
                    return;
                }
                await window.rebindTavernBooks(char, branchChats.map(branch => branch.messages));

                const chatByBranch = new Map(branchChats.map(branch => [branch.branchId, branch.messages]));
                const branchMetadata = branches.map(branch => {
                    const messages = chatByBranch.get(branch.id);
                    const { floors: floorCount, messageCount } = getChatStats(messages);
                    return {
                        ...branch,
                        floorCount,
                        messageCount,
                        wordCount: getConversationBodyLength(messages)
                    };
                });
                const manifest = {
                    type: STORY_BRANCH_CHAT_EXPORT_TYPE,
                    version: STORY_BRANCH_CHAT_EXPORT_VERSION,
                    characterName: char.name || '',
                    exportedAt: new Date().toISOString(),
                    activeBranchId: branchMetadata.some(branch => branch.id === activeBranchId)
                        ? activeBranchId
                        : STORY_BRANCH_MAIN_ID,
                    branches: branchMetadata,
                    imageAssetsEmbedded: false,
                    imageAssetsNote: '完整图片媒体包由后续 ZIP 备份支持；JSONL 中的 assetId 仅对原设备 IndexedDB 有效。'
                };
                const sanitizedBranchChats = branchChats.map(branch => ({
                    ...branch,
                    messages: sanitizeMessageGeneratedImages(branch.messages)
                }));
                const chatLines = [manifest, ...sanitizedBranchChats].map(record => JSON.stringify(record)).join('\n');
                const chatBlob = new Blob([chatLines], { type: 'application/x-ndjson;charset=utf-8' });
                const result = await cardUtils.downloadBlob(chatBlob, (char.name || 'character') + '_全部分支_chat.jsonl');
                showToast(
                    result?.displayPath
                        ? `已导出 ${branches.length} 个分支（${totalMessages} 条）到 ${result.displayPath}`
                        : `已导出 ${branches.length} 个分支，共 ${totalMessages} 条聊天记录`,
                    'success'
                );
            } catch (chatExpError) {
                console.error('Chat export error:', chatExpError);
                showToast('聊天记录导出失败: ' + chatExpError.message, 'error');
            }
        };

        const exportCharacterPng = async (index) => {
            const char = characters.value[index];
            if (!char) return;

            try {
                const v2Data = buildCharacterExportData(char);
                const pngBytes = await cardUtils.imageUrlToPngBytes(char.avatar, { crossOrigin: "Anonymous" });
                const finalPng = cardUtils.injectPngTextChunk(
                    pngBytes,
                    'chara',
                    cardUtils.encodeBase64Utf8(JSON.stringify(v2Data))
                );
                const result = await cardUtils.downloadBlob(new Blob([finalPng], { type: 'image/png' }), (char.name || 'character') + '.png');
                showToast(
                    result?.displayPath
                        ? `角色卡 PNG 已保存到 ${result.displayPath}`
                        : '角色卡 PNG 导出成功',
                    'success'
                );
            } catch (e) {
                console.error('PNG export error:', e);
                showToast('PNG 导出失败: ' + e.message, 'error');
            }
        };

        // Preset Management
        const createPreset = () => {
            editingPreset.id = undefined;
            editingPreset.data = { name: 'New Preset', content: '', enabled: false, role: 'system' };
            showPresetEditor.value = true;
        };

        const editPreset = (index) => {
            editingPreset.id = index;
            editingPreset.data = normalizePreset(JSON.parse(JSON.stringify(presets.value[index])));
            showPresetEditor.value = true;
        };

        const savePreset = () => {
            const normalizedPreset = normalizePreset(editingPreset.data);
            if (editingPreset.id !== undefined) {
                presets.value[editingPreset.id] = normalizedPreset;
            } else {
                presets.value.push(normalizedPreset);
            }
            showPresetEditor.value = false;
        };

        const deletePreset = (index) => {
            confirmAction('确定要删除这个预设吗？此操作无法撤销。', () => {
                presets.value.splice(index, 1);
                showToast('预设已删除', 'success');
            });
        };

        // Expose triggerSlash for character cards (Defined early)
        window.triggerSlash = async (text) => {
            const command = String(text || '').trim();
            if (!command) return;

            if (isConversationBusy.value) {
                showToast('正在生成中，请稍后...', 'warning');
                return;
            }

            pendingCardInteraction.value = command;
            await nextTick();
            inputBox.value?.focus();
        };

        // Lifecycle
        onMounted(async () => {
            document.addEventListener('visibilitychange', saveOnHide);
            document.addEventListener('visibilitychange', refreshNotificationPermissionOnVisible);
            document.addEventListener('fullscreenchange', syncChatFullscreenState);
            document.addEventListener('webkitfullscreenchange', syncChatFullscreenState);

            if (!await loadData()) return;
            fetchQuota(); // Fetch quota after saved settings are loaded
            refreshImageCacheStats();

            updateModalRef.value?.check(); // 必须在 loadData 之后检查，否则同步存储尚未加载

            // Check for default username
            if (user.name === '请前往设置自定义你的名称') {
                tempUserSetup.name = '';
                tempUserSetup.description = user.description;
                tempUserSetup.person = user.person || 'second';
                showUserSetupModal.value = true;
            }

            // 每次启动时强制重置温度为 1.0
            settings.temperature = 1.0;

            // --- Enforce Defaults ---

            // 1. Enforce Default Preset (破限)
            const builtinPresetDefaults = BUILTIN_CORE_PRESETS;
            const defaultPresetName = builtinPresetDefaults[0].name;
            const builtinPresetNameSet = new Set(builtinPresetDefaults.map(preset => preset.name));
            const existingBuiltinPresetMap = new Map();

            presets.value.forEach((preset) => {
                if (!preset || !builtinPresetNameSet.has(preset.name) || existingBuiltinPresetMap.has(preset.name)) {
                    return;
                }
                existingBuiltinPresetMap.set(preset.name, normalizePreset(preset));
            });

            const existingDefaultPreset = existingBuiltinPresetMap.get(defaultPresetName);
            const fallbackBuiltinEnabled = existingDefaultPreset ? existingDefaultPreset.enabled !== false : true;
            const orderedBuiltinPresets = builtinPresetDefaults.map((preset) => {
                const existingPresetData = existingBuiltinPresetMap.get(preset.name);
                return normalizePreset({
                    ...existingPresetData,
                    name: preset.name,
                    role: preset.role,
                    content: preset.content,
                    enabled: existingPresetData ? existingPresetData.enabled !== false : fallbackBuiltinEnabled
                });
            });

            presets.value = [
                ...orderedBuiltinPresets,
                ...presets.value.filter(preset => preset && !builtinPresetNameSet.has(preset.name))
            ];
            // 1.6 Enforce Default Preset (防抢话)
            syncBuiltinPreset(BUILTIN_PRESETS.antiRobbery);

            // 1.6.1 Enforce Default Preset (防神化)
            syncBuiltinPreset(BUILTIN_PRESETS.antiDeification);
            // 1.7 Enforce Default Preset (防重复)
            syncBuiltinPreset(BUILTIN_PRESETS.antiRepeat);

            // 1.7.2 Enforce Default Preset (人格内核)
            syncBuiltinPreset(BUILTIN_PRESETS.personalityCore);

            // 1.7.3 Enforce Default Preset (去User中心化)
            syncBuiltinPreset(BUILTIN_PRESETS.deUserCentric);

            // 1.7.5 Enforce Default Preset (文风（抗八股）)
            syncBuiltinPreset(BUILTIN_PRESETS.writingStyle);
            syncBuiltinPreset(BUILTIN_PRESETS.storyPanels);
            syncBuiltinPreset(BUILTIN_PRESETS.lifelike);

            // 1.7.5.1 固定 NSFW增强在文风预设之后
            syncBuiltinPreset(BUILTIN_PRESETS.nsfw);

            // 1.7.6 Enforce Default Preset (时间戳)
            syncBuiltinPreset(BUILTIN_PRESETS.timestamp);

            // 1.8 Enforce Default Preset (第二人称)
            syncBuiltinPreset({
                ...BUILTIN_PRESETS.secondPerson,
                enabled: user.person !== 'third',
                syncEnabled: true
            });

            // 1.7 Enforce Default Preset (第三人称)
            syncBuiltinPreset({
                ...BUILTIN_PRESETS.thirdPerson,
                enabled: user.person === 'third',
                syncEnabled: true
            });

            // 1.9 Enforce Default Preset (禁止规则)
            syncBuiltinPreset(BUILTIN_PRESETS.prohibited);

            // 1.10 Enforce Default Preset (COT)
            const cotPresetName = 'COT';
            const syncDynamicPresetContent = () => {
                const useThinkingOpening = usesThinkingCotTag(settings.model);
                const uiTemplateAnalysisEnabled = isUiTemplateAnalysisEnabled();
                const cotPresetContent = buildCotPresetContent({
                    memoryEnabled: memorySettings.enabled,
                    uiTemplateAnalysisEnabled,
                    storyPanelsEnabled: isStoryPanelsEnabled.value,
                    useThinkingOpening
                });
                let existingCotPreset = presets.value.find(p => p.name === cotPresetName);
                if (!existingCotPreset) {
                    presets.value.push({
                        name: cotPresetName,
                        content: cotPresetContent,
                        enabled: true
                    });
                    existingCotPreset = presets.value.find(p => p.name === cotPresetName);
                } else if (existingCotPreset.content !== cotPresetContent) {
                    existingCotPreset.content = cotPresetContent;
                }

                const prefillEnabled = isPresetEnabled(existingCotPreset);
                BUILTIN_CORE_PRESETS.forEach(preset => {
                    const prefillPhase = preset.name === '破限预注入 · AI 1' ? 1
                        : preset.name === '破限预注入 · AI 2' ? 2
                            : 0;
                    if (!prefillPhase) return;
                    const existingPreset = presets.value.find(item => item.name === preset.name);
                    if (!existingPreset) return;
                    existingPreset.content = buildCotPresetContent({
                        memoryEnabled: memorySettings.enabled,
                        uiTemplateAnalysisEnabled,
                        useThinkingOpening,
                        prefillPhase,
                        prefillEnabled,
                        prefillBaseContent: preset.content
                    });
                });
            };
            syncDynamicPresetContent();
            watch([
                () => memorySettings.enabled,
                () => settings.uiTemplateEnabled,
                () => settings.uiTemplateMainModelAnalysis,
                () => activeUiTemplates.value.length,
                isStoryPanelsEnabled,
                () => settings.model,
                isTruncationEnabled,
                () => presets.value.find(preset => preset.name === cotPresetName)?.enabled
            ], syncDynamicPresetContent);
            removeLegacyUserRegex();

            // 等默认配置写完再恢复角色，避免未加载的空聊天覆盖历史。
            await saveData({ saveChat: false, saveCharacters: false });

            // 初始化守卫解除：此后 saveData 才允许写入 user / memorySettings
            _initComplete = true;

            // 启动和手动切换走同一流程。读完聊天和记忆后才切换角色，较早的请求自动失效。
            if (characters.value.length) {
                const index = characters.value[lastActiveCharacterId.value] ? lastActiveCharacterId.value : 0;
                if (await selectCharacter(index, false, { silent: true })) await scrollChatToBottom();
            }

            // Initial Status Check
            checkAllStatuses();

            // Recover legacy STA1N /generate?token=... character avatars using the active local key.
            void recoverLegacySta1nAvatars();

            // --- Mobile Keyboard Adaptation (VisualViewport) ---
            if (window.visualViewport) {
                window.visualViewport.addEventListener('resize', handleMobileViewportResize, { passive: true });
                window.visualViewport.addEventListener('scroll', handleMobileViewportResize, { passive: true });
            }
            window.addEventListener('orientationchange', handleMobileOrientationChange, { passive: true });
            window.addEventListener('resize', handleMobileViewportResize, { passive: true });
            scheduleMobileVisualViewportSync({ force: true });

            // --- 全局点击外部区域收起面板 ---
            document.addEventListener('click', (e) => {
                if (settingsHelpTopic.value
                    && !e.target.closest('.settings-help-trigger')
                    && !e.target.closest('.settings-help-popover')) {
                    settingsHelpTopic.value = '';
                }
                if (showTokenUsageTimeFilter.value && !e.target.closest('.token-usage-time-filter-container')) {
                    showTokenUsageTimeFilter.value = false;
                }
                if (showProfileDropdown.value && !e.target.closest('.profile-dropdown-container')) {
                    showProfileDropdown.value = false;
                }
                if (showApiProviderSelector.value && !e.target.closest('.api-provider-selector-container')) {
                    showApiProviderSelector.value = false;
                }
            });
        });

        onBeforeUnmount(() => {
            activeSortable?.destroy();
            historyRowObserver?.disconnect();
            generatedImageObserver?.disconnect();
            generatedImageTasks.forEach(task => task.controller?.abort());
            generatedImageTasks.clear();
            manualImageController?.abort();
            clearManualPreview();
            colab.dispose();
            clearTimeout(imageKeysSaveTimer);
            saveImageProviderKeysNow().catch(() => { });
            imageObjectUrlRegistry.revokeAll();
            cancelImageProviderOperations();
            revokeImageTestPreviewUrl();
            workshopImageControllers.forEach(controller => controller.abort());
            workshopObjectUrls.forEach(url => { try { URL.revokeObjectURL(url); } catch (_) { } });
            workshopObjectUrls.clear();
            closeNavigation();
            document.removeEventListener('visibilitychange', saveOnHide);
            document.removeEventListener('visibilitychange', refreshNotificationPermissionOnVisible);
            document.removeEventListener('fullscreenchange', syncChatFullscreenState);
            document.removeEventListener('webkitfullscreenchange', syncChatFullscreenState);
            if (isNativeSystemBarsFullscreen || fullscreenTransition) {
                exitChatFullscreen({ silent: true }).catch(() => { });
            }
            if (window.visualViewport) {
                window.visualViewport.removeEventListener('resize', handleMobileViewportResize);
                window.visualViewport.removeEventListener('scroll', handleMobileViewportResize);
            }
            window.removeEventListener('orientationchange', handleMobileOrientationChange);
            window.removeEventListener('resize', handleMobileViewportResize);
            if (mobileViewportRaf) cancelAnimationFrame(mobileViewportRaf);
            clearTimeout(mobileKeyboardBlurTimer);
            clearTimeout(composerResizeTimer);
        });
        // 解析并截断生成的包含 HTML UI 的正文，避免闪屏问题
        const streamingContent = computed(() => {
            let mainText = stripUiTemplateUpdateBlock(parseCot(chatHistory.value.at(-1)?.content).main);
            const imageStart = /image###/i.test(mainText)
                ? cardUtils.findLastUnprotectedMatch(mainText, /image###/gi)?.index ?? -1 : -1;
            if (imageStart !== -1) {
                const imageTail = mainText.slice(imageStart + 'image###'.length);
                if (!imageTail.includes('###') && !/[\r\n]/.test(imageTail)) mainText = mainText.slice(0, imageStart);
            }
            if (!/[<~`]/.test(mainText)) return { text: mainText, showSpinner: false };
            // 只暂存未闭合的 UI；完整面板及其后的正文可以继续流式展示。
            const uiTokens = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\r\n]*`|<!--[\s\S]*?(?:-->|$)|<(script|style)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<!doctype\b[^>]*(?:>|$)|<\/?[a-z][\w:-]*(?:[^"'<>]|"[^"]*(?:"|$)|'[^']*(?:'|$))*(>|$)/gi;
            const openTags = [];
            let pendingStart = -1;
            const waitForUi = index => ({ text: mainText.slice(0, pendingStart < 0 ? index : pendingStart), showSpinner: true });
            for (const match of mainText.matchAll(uiTokens)) {
                const token = match[0];
                const fence = token.startsWith('```') ? '```' : token.startsWith('~~~') ? '~~~' : '';
                if (fence) {
                    const isHtml = /^(?:```|~~~)[ \t]*(?:html|xml|vue)\b|^(?:```|~~~)[^\n]*\n\s*<(?:!doctype|html|head|body|div|span|style|script|table|img)\b/i.test(token);
                    if (isHtml && (token.length < 6 || !token.endsWith(fence))) return waitForUi(match.index);
                    continue;
                }
                if (token.startsWith('`') || token.startsWith('<!--')) continue;
                if (match[1]) {
                    if (!/<\/(?:script|style)\s*>$/i.test(token)) return waitForUi(match.index);
                    continue;
                }
                if (/^<!doctype\b/i.test(token)) {
                    if (pendingStart < 0) pendingStart = match.index;
                    continue;
                }
                const tag = token.match(/^<(\/?)(html|div|script|style)(?=[\s/>]|$)/i);
                if (!tag) continue;
                if (match[2] !== '>') return waitForUi(match.index);
                const name = tag[2].toLowerCase();
                if (!tag[1]) {
                    if (pendingStart < 0) pendingStart = match.index;
                    openTags.push(name);
                } else {
                    const openIndex = openTags.lastIndexOf(name);
                    if (openIndex < 0) continue;
                    openTags.splice(openIndex);
                    if (!openTags.length) pendingStart = -1;
                }
            }
            return pendingStart < 0 ? { text: mainText, showSpinner: false } : waitForUi(pendingStart);
        });

        const switchProfile = (id) => {
            const profile = userProfiles.value.find(p => p.uuid === id);
            if (profile) {
                activeProfileId.value = id;
                Object.assign(user, { preferences: '', ...JSON.parse(JSON.stringify(profile)) });
                saveData();
                showToast(`已切换为人设: ${user.name}`, 'success');
            }
        };

        const createNewProfile = () => {
            const newProfile = {
                uuid: generateUUID(),
                name: '新人设',
                description: '',
                preferences: '',
                avatar: null,
                person: 'second'
            };
            userProfiles.value.push(newProfile);
            switchProfile(newProfile.uuid);
        };



        const deleteProfile = (id) => {
            if (userProfiles.value.length <= 1) {
                showToast('无法删除唯一的人设', 'error');
                return;
            }

            confirmAction('确定要删除此人设吗？此操作不可逆。', () => {
                const index = userProfiles.value.findIndex(p => p.uuid === id);
                if (index !== -1) {
                    userProfiles.value.splice(index, 1);
                    if (activeProfileId.value === id) {
                        switchProfile(userProfiles.value[0].uuid);
                    } else {
                        saveData();
                    }
                    showToast('人设已删除', 'success');
                }
            });
        };

        const activeKeepFloors = computed(() => memorySettings.summaryKeepFloors);
        const keepFloorsSliderMin = SUMMARY_KEEP_FLOORS_MIN;
        const keepFloorsSliderMax = SUMMARY_KEEP_FLOORS_MAX;
        const keepFloorsSlider = computed({
            get: () => memorySettings.summaryKeepFloors,
            set: value => {
                memorySettings.summaryKeepFloors = normalizeKeepFloors(
                    value, SUMMARY_KEEP_FLOORS_MIN, SUMMARY_KEEP_FLOORS_MAX, SUMMARY_KEEP_FLOORS_DEFAULT
                );
            }
        });
        const classicMemoryPageCount = computed(() => Math.max(1, Math.ceil(classicMemories.value.length / LIST_PAGE_SIZE)));
        watch(classicMemoryPageCount, pageCount => { classicMemoryPage.value = Math.min(classicMemoryPage.value, pageCount); });
        watch(() => currentCharacter.value?.uuid, () => { classicMemoryPage.value = 1; });
        const displayedClassicMemories = computed(() => {
            const messagesById = new Map(
                chatHistory.value.filter(message => message?.id).map(message => [message.id, message])
            );
            const currentTurnsByAssistantId = new Map();
            buildConversationTurnSnapshot().turns.forEach(turnInfo => {
                getClassicTurnSourceIds(turnInfo, 'assistant').forEach(id => currentTurnsByAssistantId.set(id, turnInfo.turn));
            });
            const getLiveLength = (ids, fallback) => {
                const texts = (ids || [])
                    .map(id => messagesById.get(id))
                    .filter(Boolean)
                    .map(message => parseMessage(message).main);
                return texts.length
                    ? texts.reduce((total, text) => total + text.length, 0)
                    : parseCot(fallback || '').main.length;
            };
            const sortedMemories = [...classicMemories.value]
                .map(memory => {
                    const liveTurns = (memory.sourceAssistantIds || [])
                        .map(id => currentTurnsByAssistantId.get(id))
                        .filter(Number.isFinite);
                    const storedRange = getClassicMemoryTurnRange(memory);
                    const displayTurnStart = isSecondaryClassicMemory(memory)
                        ? (liveTurns.length ? Math.min(...liveTurns) : storedRange.start)
                        : (liveTurns[0] || Number(memory.turn) || 1);
                    const displayTurnEnd = isSecondaryClassicMemory(memory)
                        ? (liveTurns.length ? Math.max(...liveTurns) : storedRange.end)
                        : displayTurnStart;
                    return { memory, displayTurnStart, displayTurnEnd };
                })
                .sort((a, b) => b.displayTurnEnd - a.displayTurnEnd);
            const start = (classicMemoryPage.value - 1) * LIST_PAGE_SIZE;
            return sortedMemories.slice(start, start + LIST_PAGE_SIZE)
                .map(({ memory, displayTurnStart, displayTurnEnd }) => {
                    const sourceMemories = isSecondaryClassicMemory(memory)
                        ? getSecondaryClassicSourceMemories(memory)
                        : [];
                    const userFallback = memory.sourceUserText
                        || sourceMemories.map(item => item.sourceUserText || '').filter(Boolean).join('\n\n');
                    const assistantFallback = memory.sourceAssistantText
                        || sourceMemories.map(item => item.sourceAssistantText || '').filter(Boolean).join('\n\n');
                    const userChars = getLiveLength(memory.sourceUserIds, userFallback);
                    const assistantChars = getLiveLength(memory.sourceAssistantIds, assistantFallback);
                    const summaryChars = parseCot(memory.summary || '').main.length;
                    return {
                        ...memory,
                        displayTurn: displayTurnEnd,
                        displayTurnStart,
                        displayTurnEnd,
                        originalChars: userChars + assistantChars,
                        compressedChars: isSecondaryClassicMemory(memory)
                            ? getClassicSecondaryMemoryMarker(memory).length + summaryChars
                            : userChars + summaryChars
                    };
                });
        });
        const memoryStats = computed(() => ({ activeTotal: classicMemories.value.length }));

        // 点正文里的记忆引用，查看 AI 当时依据的总结记忆；按编号在当前分支的记忆（含已合并的原始总结）里查找。
        const memoryCitationNos = ref([]);
        const memoryCitationItems = computed(() => {
            if (!memoryCitationNos.value.length) return [];
            const byNo = new Map(flattenClassicMemories(classicMemories.value).map(memory => [memory.no, memory]));
            return memoryCitationNos.value.map(no => {
                const memory = byNo.get(no);
                if (!memory) return { no, missing: true };
                return {
                    no,
                    turnLabel: `第 ${memoryCitationLabels.value.get(no)} 轮`,
                    summary: memory.summary
                };
            });
        });
        const showMemoryCitation = (nos) => {
            const numbers = [...new Set(String(nos || '').split(',').map(Number).filter(no => Number.isInteger(no) && no > 0))];
            if (numbers.length) memoryCitationNos.value = numbers;
        };
        const openMemoryCitation = (event) => showMemoryCitation(event.target.closest?.('.memory-cite, .memory-cite-text')?.dataset.memoryNos);
        // HTML 卡片在 iframe 里渲染，卡片脚本借这里的处理给引用加角标，点击后在这里打开判断依据。
        window.RPHubMemoryCitations = {
            decorate: decorateMemoryCitations,
            open: showMemoryCitation,
            frameStyle: () => {
                const tone = getComputedStyle(document.documentElement).getPropertyValue('--primary-500').trim() || '99 102 241';
                return `.memory-cite-text{text-decoration:underline dotted rgb(${tone} / .75);text-decoration-thickness:1.5px;text-underline-offset:.3em;cursor:pointer}`
                    + `.memory-cite{display:inline-flex;align-items:center;justify-content:center;min-width:1.4em;height:1.4em;margin:0 .15em;padding:0 .35em;border:0;border-radius:999px;background:rgb(${tone} / .14);color:rgb(${tone});font:700 .75em/1 system-ui,sans-serif;vertical-align:.4em;cursor:pointer}`;
            }
        };

        const applyPersonPresetSelection = (person) => {
            user.person = person === 'third' ? 'third' : 'second';
            const secondPersonPreset = presets.value.find(preset => preset.name === '第二人称');
            const thirdPersonPreset = presets.value.find(preset => preset.name === '第三人称');
            if (secondPersonPreset) secondPersonPreset.enabled = user.person === 'second';
            if (thirdPersonPreset) thirdPersonPreset.enabled = user.person === 'third';
        };

        return {
            switchProfile, createNewProfile, deleteProfile, userProfiles, activeProfileId, showProfileDropdown,
            streamingContent, stripUiTemplateUpdateBlock, replaceUserNamePlaceholder,
            currentView, showDescriptionPanel, showModelSelector, modelSelectionTarget, openModelSelector, showChatModelSelector, showCharacterEditor, showAddCharacterMenu, showPresetEditor, showUiTemplateEditor,
            showActiveToolEditor,
            showExportModal, exportItems, selectedExportIndices, // Export Modal
            showContextViewerModal, lastContextMessages, lastTriggeredWorldInfos,
            lastContextTotalLength, // Context Viewer
            showSessionManagerModal, showSessionNameEditor, sessionNameDraft,
            storySessions, activeStorySessionId, selectedStorySessionId, currentStorySession,
            storySessionSwitching, switchingConversation, selectedStorySessionCanDelete,
            openStorySessionManager, createStorySession, switchStorySession, quickNewSession,
            greetingChoice, switchGreeting, tavernHelper: tavern.ui, tavernMount: tavern.mount,
            tavernHint, tavernHintDismissed, openTavernSettings, tavernSettingsFromChat,
            openStorySessionNameEditor, saveStorySessionName, deleteSelectedStorySession,
            showStoryBranchModal, showStoryBranchNameEditor, storyBranchNameDraft,
            storyBranches, storyRouteMap, currentStoryBranch, selectedStoryRouteNode,
            storyBranchSwitching, storyRouteMapDragging,
            selectedStoryRouteCanDelete,
            openStoryBranchModal, openStoryBranchNameEditor, saveStoryBranchName,
            createStoryBranch, deleteSelectedStoryBranch,
            switchStoryBranch, handleStoryRouteNodeClick,
            startStoryRouteDrag, moveStoryRouteDrag, endStoryRouteDrag,
            tokenUsageHistory, tokenUsagePage, tokenUsagePageCount, tokenUsageFilter, tokenUsageTimeFilter,
            showTokenUsageTimeFilter, tokenUsageTimeFilterOptions, tokenUsageTimeFilterLabel,
            filteredTokenUsageHistory, tokenUsageStats, displayedTokenUsageHistory,
            latestMainTokenUsage, formatLatestTokenCount,
            getUncachedInputTokens, formatTokenCount, formatTokenAggregate, formatTokenUsageTime, getTokenUsageCategory, clearTokenUsageHistory,
            ...backupActions,
            showCharacterExportModal, openCharacterExportModal, confirmCharacterExport, // Character Export Modal
            updateModalRef, latestUpdateConfig,
            updateAppInfo, updateCheckState, updateChecking, notificationPermissionState, isNativeApp,
            updateChannelOptions, updateNotifyChannelOptions, currentAppVersionText,
            notificationPermissionText, showNotificationPermissionGuide, updateStatusText, updateLastCheckedText, updateReleaseUrl,
            checkAppUpdateNow, requestUpdateNotificationPermission, openUpdateNotificationSettings,
            openUpdateReleasePage, onUpdateChannelChange,
            handleUpdateAppInfo, handleUpdateCheckState, handleUpdateChannelInit,
            showConfirmModal, confirmMessage, isGeminiModel, isTruncationEnabled, isPresetEnabled, reasoningEffortSlider, reasoningEffortLabel, reasoningEffortOptions,
            modelFields, modelLabel, selectorField, selectorProviderId, selectorModel, selectorCatalog, providerChoices, browseProvider,
            isGenerating, isReceiving, isThinking, hasActiveToolInlineWork, isConversationBusy, activeToolContinuationMessageId, activeToolContinuationHasResponse, userInput, pendingCardInteraction, clearPendingCardInteraction, pendingChatImages, pendingChatImageReadCount, requestChatImageSelection, handleChatImageSelection, removePendingChatImage, modelSearchQuery, activeModelTag, modelTags, characterSearchQuery, filteredModels, filteredCharacters,
            colab, colabDefault, forgetColabAccount, manualImage, drawManualImage, saveManualImage,
            user, settings, imageProviderKeys, activeImageProvider, activeImageProviderConfig, activeImageProviderKey, activeImageProtocolDriver,
            isCustomImageProvider, showImageAuthFields, imageProviderSelectOptions, imageDriverOptions, imageAuthTypeOptions,
            aihubmixEndpointModeOptions, imageModerationOptions, imageResolutionOptions, imagePromptOptimizeModelOptions, imageRefineProviderOptions, imageRefineProviderId, imageRefineDefaultModelLabel, imageRefineProviderUnsupported, onImageRefineProviderChange, imageRefineTriggerOptions, comfyWorkflowModeOptions, seedreamModelOptions, supportsGptImageApiMode, gptImageApiModeOptions, isDalleImageModel, isFixedSizeImageModel, isImageResolutionDisabled, activeImageSizeOptions, fetchedImageModels, fetchedImageModelOptions, imageModelsLoading,
            imageTestLoading, imageTestPreviewUrl, imageTestError, customDomainKeyWarning, imageGenerationService,
            imageCacheStats, imageCacheBusy, formatImageCacheBytes, refreshImageCacheStats, cleanupOrphanImageCache,
            onImageProviderSelectChange, addCustomImageProvider, deleteActiveCustomImageProvider,
            onCustomDriverChange, onCustomBaseUrlChange, invalidateFetchedImageModels, onAihubmixEndpointModeChange, updateImageProviderParam, showImageBaseUrlInput,
            probeActiveImageProvider, fetchActiveImageModels, testActiveImageProvider,
            apiProviderOptions, selectedApiProvider, isCustomApiProvider, customApiProviderOptions, showApiProviderSelector, selectApiProvider, characters, currentCharacter, currentCharacterAvatar, currentCharacterIndex, switchingCharacterIndex, chatHistory, displayedChatMessages, handleChatScroll, presets, presetRoleOptions, fontSizeRange, availableImageStyleOptions, activeProtocolImageStyleOptions, naturalStylePresets, applyNaturalStylePreset, onActiveProtocolStyleChange, imageModelOptions, imageStyleOptions, imageSizeOptions, imageGenCountOptions, scopeOptions, uiTemplatePlacementOptions, worldInfoPositionOptions, getPresetRoleLabel, getPresetRoleDisplayLabel, getPresetRoleBadgeClass, getSortableItemKey, regexScripts, worldInfo,
            activeTools, activeToolAggressivenessOptions: ACTIVE_TOOL_AGGRESSIVENESS_OPTIONS, editingActiveTool, normalizeActiveTools, isWebActiveTool, getActiveToolDisplayDescription, getActiveToolResultCountMin, getActiveToolResultCountMax,
            getToolCallModeText, hasThinkingOrTools, isMessageThinkingOrRunning, isThinkingSummaryOpen, toggleThinkingSummary, markThinkingSummaryDetailOpened, getTimelineSteps,
            isStyleFilterDetailsOpen, toggleStyleFilterDetails, getStyleFilterHitSegments,
            chatRoundStats, conversationBodyLength, summaryCompressedBodyLength, summaryCompressionRate,
            editingCharacter, editingPreset, editingUiTemplate, toasts, chatContainer, isChatFullscreen, isMobileKeyboardOpen, inputIsland, isMobileComposerCollapsed, expandMobileComposer, handleChatContainerClick, inputBox, messageElements,
            isGeneratorLoading, generatorUrl, onGeneratorLoad, // Generator exports
            isSquareLoading, squareUrl, onSquareLoad, // Square exports
            isNovelLoading, novelUrl, onNovelLoad, // Novel exports
            editorTab, characterDisplayLimit, hasOpenedCharacterManager, isDesktopCharacterLayout, characterGridView, characterDeck, useCharacterDeck, displayedCharacters, loadMoreCharacters, getCharacterWICount, getCharacterRegexCount,
            isAutoImageGenEnabled,
            apiStatus, apiLatency, imageGenStatus, imageGenLatency, checkAllStatuses, // Status Exports
            toggleAutoImageGen, setWorldInfoEnabled, handleGeneratedImageReroll,
            quotaValue, quotaLoading, quotaError,
            // Memory System Exports
            classicMemoryPage, classicMemoryPageCount, memorySettings, retryingClassicMemoryId, retryClassicMemory,
            isActiveBatchExtracting: isClassicBatchExtracting,
            showMemoryBackfillModal, memoryBackfillProgress,
            startBatchMemoryExtraction, abortBatchExtraction: abortClassicBatchExtraction,
            activeKeepFloors, keepFloorsSlider, keepFloorsSliderMin, keepFloorsSliderMax,
            // 滑块值映射：4-10 为变量分析消息层数。
            uiTemplateAnalysisDepthSlider: computed({
                get: () => Math.max(4, Math.min(10, Number(settings.uiTemplateAnalysisDepth) || 4)),
                set: (val) => { settings.uiTemplateAnalysisDepth = Math.max(4, Math.min(10, Number(val) || 4)); }
            }),
            displayedClassicMemories,
            memoryStats, memoryCitationNos, memoryCitationItems, openMemoryCitation,
            clearAllMemories: () => {
                confirmAction('确定要清空所有总结记忆及其向量吗？两个模式共享这些记忆，此操作无法撤销。', async () => {
                    abortClassicBatchExtraction();
                    classicMemories.value = [];
                    await saveClassicMemoriesNow();
                    showToast('记忆已清空', 'success');
                });
            },
            toggleNavigation, closeNavigation,
            anko, rollAnko: () => anko.toss(generateRandomResultForTool),
            replyAssist, useReplySuggestion, latestReply, latestTurnReply, requestLatestSuggestions,
            isChatFullscreenTransitioning, isTavernPanelCollapsed,
            fetchModels, selectModel, sendMessage, autoResizeInput, handleChatInputFocus, handleChatInputBlur, stopGeneration, clearChat, toggleChatFullscreen,
            handleConfirm, handleCancel, // Export handlers
            copyMessage, playMessageActionFeedback, canDeleteMessage, deleteMessage, regenerateMessage,
            editMessage, saveEditMessage, cancelEditMessage,
            createNewCharacter, editCharacter, saveCharacter, deleteCharacter, selectCharacter, toggleCharacterFavorite, isCharacterFavorite,
            currentUiTemplates, activeUiTemplates, uiTemplateUpdateStatus, createUiTemplate, editUiTemplate, saveUiTemplate, deleteUiTemplate, importUiTemplates, updateUiTemplatesFromChat, renderEditingUiTemplatePreview, handleUiTemplateClick,
            isBatchDeleteMode, isNavigationOpen, selectedCharacterIndices, toggleBatchDeleteMode, toggleCharacterSelection, batchDeleteCharacters,
            handleAvatarUpload, importCharacter,
            createPreset, editPreset, savePreset, deletePreset,
            renderMarkdown, messageUsesWideLayout, parseMessage, lastSelfIndex, offscreenRowHeights, closeCharacterEditor: () => showCharacterEditor.value = false,
            openExportModal: (type) => {
                exportType.value = type;
                selectedExportIndices.value.clear();

                if (type === 'presets') {
                    exportItems.value = presets.value;
                } else if (type === 'regex') {
                    exportItems.value = regexScripts.value;
                } else if (type === 'worldinfo') {
                    exportItems.value = worldInfo.value;
                } else if (type === 'uitemplates') {
                    exportItems.value = currentUiTemplates.value;
                }

                showExportModal.value = true;
            },
            toggleExportSelection: (index) => {
                if (selectedExportIndices.value.has(index)) {
                    selectedExportIndices.value.delete(index);
                } else {
                    selectedExportIndices.value.add(index);
                }
            },
            selectAllExportItems: () => {
                exportItems.value.forEach((_, index) => selectedExportIndices.value.add(index));
            },
            deselectAllExportItems: () => {
                selectedExportIndices.value.clear();
            },
            confirmExport: async () => {
                const indices = Array.from(selectedExportIndices.value).sort((a, b) => a - b);
                const items = indices.map(i => exportItems.value[i]);

                if (items.length === 0) return;

                let fileName = 'export.json';
                let dataToExport = items;

                if (exportType.value === 'presets') {
                    fileName = 'presets.json';
                    // Presets are exported as a direct array of objects
                } else if (exportType.value === 'regex') {
                    fileName = 'regex_scripts.json';
                    dataToExport = items.map(script => toRegexExportEntry(script));
                } else if (exportType.value === 'worldinfo') {
                    fileName = 'world_info.json';
                    // World Info should be wrapped in entries object
                    dataToExport = { entries: items.map(toWorldInfoExportEntry) };
                } else if (exportType.value === 'uitemplates') {
                    fileName = `${currentCharacter.value?.name || 'global'}_ui_templates.json`;
                    dataToExport = {
                        type: 'rp-hub-ui-templates',
                        templates: items.map(toUiTemplateExportEntry)
                    };
                }

                try {
                    const result = await downloadJsonFile(dataToExport, fileName);
                    showExportModal.value = false;
                    showToast(
                        result?.displayPath
                            ? `已导出 ${items.length} 个项目到 ${result.displayPath}`
                            : `成功导出 ${items.length} 个项目`,
                        'success'
                    );
                } catch (e) {
                    console.error('Export error:', e);
                    showToast('导出失败: ' + e.message, 'error');
                }
            },

            importPresets: (event) => readJsonFileInput(event, data => {
                const items = Array.isArray(data) ? data : [data];
                if (items.length > 0) {
                    presets.value = [...presets.value, ...items.map(normalizePreset)];
                    showToast(`成功导入 ${items.length} 条预设`, 'success');
                }
            }, () => showToast('导入失败: 格式错误', 'error')),

            // Regex Methods
            importRegex: (event) => readJsonFileInput(event, data => {
                const items = Array.isArray(data) ? data : [data];
                const fallbackScope = currentCharacter.value ? 'character' : 'global';
                const normalized = items.map(script => {
                    const scope = script?.scope || fallbackScope;
                    const result = cardUtils.normalizeImportedRegexScript(
                        { ...script, scope },
                        { fallbackScope: scope, systemNames: systemRegexNames }
                    );
                    if (Object.prototype.hasOwnProperty.call(script || {}, 'name')) result.name = script.name;
                    else if (!script?.scriptName) delete result.name;
                    if (!Object.prototype.hasOwnProperty.call(script || {}, 'regex') && !script?.findRegex) delete result.regex;
                    return result;
                });

                regexScripts.value = [...regexScripts.value, ...normalized];
                showToast(`成功导入 ${normalized.length} 个正则脚本`, 'success');
            }, error => showToast(`导入失败: ${error.message}`, 'error')),
            createRegex: () => {
                editingRegex.id = undefined;
                editingRegex.data = {
                    name: 'New Script',
                    regex: '',
                    flags: 'g',
                    replacement: '',
                    placement: [1, 2],
                    scope: currentCharacter.value ? 'character' : 'global',
                    markdownOnly: false,
                    promptOnly: false,
                    runOnEdit: false,
                    minDepth: null,
                    maxDepth: null
                };
                showRegexEditor.value = true;
            },
            editRegex: (index) => {
                editingRegex.id = index;
                editingRegex.data = normalizeRegexScript({ ...regexScripts.value[index] });
                showRegexEditor.value = true;
            },
            saveRegex: () => {
                const data = normalizeRegexScript(editingRegex.data, editingRegex.data.scope);
                if (editingRegex.id !== undefined) {
                    regexScripts.value[editingRegex.id] = data;
                } else {
                    regexScripts.value.push(data);
                }
                showRegexEditor.value = false;
            },
            deleteRegex: (index) => {
                confirmAction('确定要删除这个正则脚本吗？此操作无法撤销。', () => {
                    regexScripts.value.splice(index, 1);
                    showToast('正则脚本已删除', 'success');
                });
            },

            editActiveTool: (index) => {
                const tool = activeTools.value[index];
                if (!tool) return;
                editingActiveTool.id = index;
                editingActiveTool.data = normalizeActiveTool(JSON.parse(JSON.stringify(tool)));
                showActiveToolEditor.value = true;
            },
            saveActiveTool: () => {
                const index = editingActiveTool.id;
                if (index === undefined || !activeTools.value[index]) {
                    showActiveToolEditor.value = false;
                    return;
                }
                const previous = activeTools.value[index];
                const data = normalizeActiveTool({
                    ...previous,
                    resultCount: editingActiveTool.data.resultCount,
                    resultCountVersion: ACTIVE_TOOL_RESULT_COUNT_VERSION,
                    tavilyApiKey: editingActiveTool.data.tavilyApiKey
                });
                activeTools.value[index] = data;
                normalizeActiveTools();
                showActiveToolEditor.value = false;
                showToast('工具设置已保存', 'success');
            },

            // World Info Methods
            importWorldInfo: (event) => readJsonFileInput(event, data => {
                let entries = [];
                if (Array.isArray(data)) {
                    entries = data;
                } else if (Array.isArray(data?.entries)) {
                    entries = data.entries;
                } else if (data?.entries && typeof data.entries === 'object') {
                    entries = Object.values(data.entries);
                }
                if (entries.length > 0) {
                    const normalizedEntries = entries.map(normalizeWorldInfoEntry);
                    worldInfo.value = [...worldInfo.value, ...normalizedEntries];
                    syncWorldInfoToCurrentCharacter();
                    showToast('世界书导入成功', 'success');
                }
            }, () => showToast('导入失败: 格式错误', 'error')),
            createWorldInfo: () => {
                editingWorldInfo.id = undefined;
                editingWorldInfo.data = {
                    // Basic
                    comment: '',
                    keys: [],
                    content: '',
                    enabled: true,
                    scope: currentCharacter.value ? 'character' : 'global',

                    // Position & Order
                    position: 'global_note',
                    depth: 4,
                    order: 100,

                    // Matching Strategy
                    useRegex: false,
                    scanDepth: 2,
                    probability: 100,
                    useProbability: true,

                    constant: false
                };
                setWorldInfoKeysText(editingWorldInfo.data.keys);
                showWorldInfoEditor.value = true;
            },
            editWorldInfo: (index) => {
                editingWorldInfo.id = index;
                const data = JSON.parse(JSON.stringify(worldInfo.value[index]));
                // Ensure defaults
                if (!data.position) data.position = 'at_depth';
                if (data.depth === undefined) data.depth = 4;
                if (data.order === undefined) data.order = 100;
                if (data.probability === undefined) data.probability = 100;
                if (data.useProbability === undefined) data.useProbability = true;
                if (!data.comment) data.comment = '';
                if (!data.scope) data.scope = 'character';

                // New fields defaults
                if (data.useRegex === undefined) data.useRegex = false;
                if (data.scanDepth === undefined) data.scanDepth = 2;
                if (data.constant === undefined) data.constant = false;

                editingWorldInfo.data = normalizeWorldInfoEntry(data);
                setWorldInfoKeysText(editingWorldInfo.data.keys);
                showWorldInfoEditor.value = true;
            },
            saveWorldInfo: () => {
                editingWorldInfo.data.keys = parseWorldInfoKeysText(worldInfoKeysText.value, editingWorldInfo.data.useRegex);
                const data = normalizeWorldInfoEntry(editingWorldInfo.data);
                if (editingWorldInfo.id !== undefined) {
                    worldInfo.value[editingWorldInfo.id] = data;
                } else {
                    worldInfo.value.push(data);
                }
                syncWorldInfoToCurrentCharacter();
                showWorldInfoEditor.value = false;

            },
            deleteWorldInfo: (index) => {
                confirmAction('确定要删除这个世界书条目吗？此操作无法撤销。', () => {
                    worldInfo.value.splice(index, 1);
                    syncWorldInfoToCurrentCharacter();
                    showToast('世界书条目已删除', 'success');
                });
            },

            showRegexEditor, showWorldInfoEditor, editingRegex, editingWorldInfo, worldInfoKeysText, updateEditingWorldInfoKeys,
            saveWorldInfoSettings: () => setStoredValue('worldinfo_settings', worldInfoSettings)
                .catch(() => showToast('世界书设置保存失败，请重试', 'error')),
            worldInfoSettings, showWorldInfoSettings, showMemorySettings, settingsHelpTopic, showActiveToolSettings, showUiTemplateSettings, estimatedGenerationTime, currentWaitTime,
            globalConfirmModal,

            // User Setup Method
            showUserSetupModal, tempUserSetup,
            handleUserAvatarUpload: (event) => {
                const file = event.target.files[0];
                if (file) {
                    const reader = new FileReader();
                    reader.onload = async (e) => {
                        try {
                            user.avatar = await compressImage(e.target.result, 200, 0.6);
                        } catch (err) {
                            user.avatar = e.target.result;
                        }
                        saveData();
                    };
                    reader.readAsDataURL(file);
                }
            },
            saveUserSetup: () => {
                if (!tempUserSetup.name || tempUserSetup.name === '请前往设置自定义你的名称') {
                    showToast('请输入有效的名称', 'error');
                    return;
                }
                user.name = tempUserSetup.name;
                applyPersonPresetSelection(tempUserSetup.person);

                showUserSetupModal.value = false;
                saveData();
                showToast('用户信息已保存', 'success');
            },

            // Person Toggle Logic
            isSecondPerson: computed(() => user.person !== 'third'),
            togglePerson: (person) => {
                applyPersonPresetSelection(person);
                showToast(user.person === 'second' ? '已切换至第二人称视角' : '已切换至第三人称视角', 'success');
                saveData();
            },

            // Auto Image Gen Inquiry
            showAutoImageGenModal,

            setAutoImageGen: (enabled) => {
                const autoImageGenWIName = '自动生图';
                const entry = worldInfo.value.find(w => w.comment === autoImageGenWIName);
                if (entry) {
                    entry.enabled = enabled;
                    showToast(enabled ? '自动生图已开启' : '已保持关闭状态', enabled ? 'success' : 'info');
                }
                showAutoImageGenModal.value = false;
                saveData();
            }
        };
    }
});

// 公共弹窗部件需要全局注册，供其他弹窗组件内部直接复用。
app.component('ModalShell', ModalShell);
app.component('ModalHeader', ModalHeader);
app.mount('#app');
