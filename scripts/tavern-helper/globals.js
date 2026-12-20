import _ from 'lodash';
import { klona } from 'klona';
import * as Vue from 'vue';
import * as Pinia from 'pinia';
import * as YAML from 'yaml';
import { z } from 'zod';
import $ from 'jquery';
import { chat, chat_metadata, saveChatConditional } from './adapter.js';

// MVU captures the save callback at module evaluation time.
Object.assign(window, {
    _, klona, z, YAML, Vue, Pinia, toRef: Vue.toRef, $, jQuery: $,
    SillyTavern: { chat, chat_metadata, saveChat: saveChatConditional }
});
