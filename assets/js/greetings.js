// Shared by the chat character editor and the standalone workshop.
(function () {
    const { greetingFields, greetingLabel, hasHelperScripts, renderStaticGreeting } = window.RPHubCardUtils;
    if (location.protocol === 'file:') document.documentElement.classList.add('rphub-local-file');

    const GreetingEditor = {
        props: { character: { type: Object, required: true }, workshop: Boolean },
        emits: ['change', 'preview'],
        data: () => ({ selected: 0, previewing: false }),
        computed: {
            helperTextMode() { return hasHelperScripts(this.character); },
            previewHtml() {
                return renderStaticGreeting(this.items[this.selected], '暂无静态内容');
            },
            items() {
                const fields = greetingFields(this.character);
                return [fields.first_mes, ...fields.alternate_greetings];
            }
        },
        watch: {
            character() { this.selected = 0; this.previewing = false; },
            'items.length'(length) { this.selected = Math.min(this.selected, length - 1); }
        },
        methods: {
            greetingLabel,
            togglePreview() {
                if (this.workshop) return this.$emit('preview', this.items[this.selected]);
                this.previewing = !this.previewing;
                if (!this.previewing) this.$nextTick(() => this.$refs.text?.focus());
            },
            update(items, selected) {
                const [first_mes = '', ...alternate_greetings] = items;
                this.selected = Math.max(0, selected);
                this.$emit('change', { first_mes, alternate_greetings });
            },
            edit(text) {
                const items = this.items.slice();
                items[this.selected] = text;
                this.update(items, this.selected);
            },
            add() {
                this.previewing = false;
                this.update([...this.items, ''], this.items.length);
                this.$nextTick(() => this.$refs.text?.focus());
            },
            move(to) {
                if (to < 0 || to >= this.items.length) return;
                const items = this.items.slice();
                items.splice(to, 0, ...items.splice(this.selected, 1));
                this.update(items, to);
            },
            remove() {
                if (this.items[this.selected] && !window.confirm(`确定删除开场白 ${this.selected + 1} 吗？`)) return;
                const items = this.items.filter((_, i) => i !== this.selected);
                if (!this.selected && !items[0]?.trim()) {
                    const next = items.findIndex(text => text.trim());
                    if (next > 0) items.unshift(...items.splice(next, 1));
                }
                this.update(items, Math.min(this.selected, items.length - 1));
            }
        },
        template: `
            <div class="greeting-editor" :class="{ 'greeting-editor--workshop': workshop }">
                <div class="greeting-toolbar">
                    <select v-model.number="selected" aria-label="选择开场白">
                        <option v-for="(text, i) in items" :key="i" :value="i">
                            开场白 {{ i + 1 }}{{ i === 0 ? ' · 默认' : '' }}{{ text.trim() ? ' · ' + greetingLabel(text) : '' }}
                        </option>
                    </select>
                    <button type="button" title="新增开场白" aria-label="新增开场白" @click="add"><i class="g-icon g-plus"></i></button>
                    <button type="button" title="上移" aria-label="上移" :disabled="!selected" @click="move(selected - 1)"><i class="g-icon g-up"></i></button>
                    <button type="button" title="下移" aria-label="下移" :disabled="selected >= items.length - 1" @click="move(selected + 1)"><i class="g-icon g-down"></i></button>
                    <button type="button" title="设为默认" aria-label="设为默认" :disabled="!selected || !items[selected]?.trim()" @click="move(0)"><i class="g-icon g-star"></i></button>
                    <button type="button" title="删除开场白" aria-label="删除开场白" :disabled="items.length === 1" @click="remove"><i class="g-icon g-trash"></i></button>
                </div>
                <div v-if="previewing" :key="selected" class="greeting-preview" role="region"
                    aria-label="开场白预览" tabindex="0" v-html="previewHtml"></div>
                <textarea v-show="!previewing" ref="text" aria-label="开场白正文" :value="items[selected]" @input="edit($event.target.value)"
                    placeholder="角色卡的首次对话开场白..."></textarea>
                <div class="greeting-meta">
                    <span>{{ selected + 1 }} / {{ items.length }} · {{ items[selected]?.length || 0 }} 字</span>
                    <button type="button" :disabled="!previewing && !items[selected]?.trim()" @click="togglePreview">
                        <i class="g-icon g-eye"></i>{{ previewing ? '返回编辑' : workshop && !helperTextMode ? '预览 UI' : '静态预览' }}
                    </button>
                </div>
            </div>`
    };

    const GreetingSwitcher = {
        props: { current: Number, count: Number, labels: Array, helperTextMode: Boolean },
        emits: ['step'],
        template: `
            <div class="greeting-switcher" role="group" aria-label="切换开场白" @click.stop>
                <button type="button" title="上一条开场白" aria-label="上一条开场白" @click="$emit('step', -1)"><i class="g-icon g-prev"></i></button>
                <select :value="current" aria-label="选择初始开场白" @change="$emit('step', Number($event.target.value) - current)">
                    <option v-for="(label, i) in labels" :key="i" :value="i">
                        开场白 {{ i + 1 }}{{ i === current ? ' / ' + count : ' · ' + label }}
                    </option>
                </select>
                <button type="button" title="下一条开场白" aria-label="下一条开场白" @click="$emit('step', 1)"><i class="g-icon g-next"></i></button>
                <span v-if="helperTextMode" class="greeting-mode" title="酒馆助手未启用">静态模式</span>
            </div>`
    };

    window.RPHubGreetings = { GreetingEditor, GreetingSwitcher };
})();
