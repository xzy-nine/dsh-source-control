/**
 * AI 提交提示词的读取层：加载 ai-commit-prompts.json 并代入占位符。
 *
 * JSON 是提示词文本的唯一数据源，本层只声明类型与代入逻辑，不含任何文本内容。
 */
import source from './ai-commit-prompts.json' with { type: 'json' };

/** AI 提交生成的提示词文本；占位符由调用方代入。 */
export interface AiCommitPromptTexts {
	/** 系统提示词主体。 */
	readonly system: string;
	/** 指定语言时追加到系统提示词末尾，占位符 `{language}`；未指定语言时不追加。 */
	readonly language: string;
	/** 被合并入的提交段，占位符 `{commits}`；非合并提交时不追加。 */
	readonly merged: string;
	/** 变更子模块的新提交段，占位符 `{submodules}`；没有变更子模块时不追加。 */
	readonly submodules: string;
	/** 二进制文件清单段，占位符 `{paths}`；无二进制文件时不追加。 */
	readonly binary: string;
	/** 普通生成的用户请求模板，占位符 `{diff}`。 */
	readonly request: string;
	/** 修补上一次提交时的用户请求模板，占位符 `{diff}`。 */
	readonly requestAmend: string;
}

/** 提示词文本，数据源为 ai-commit-prompts.json。 */
export const AI_COMMIT_PROMPTS: AiCommitPromptTexts = source;

export { fillTemplate as fillPrompt } from '../../shared/fill-template.js';
