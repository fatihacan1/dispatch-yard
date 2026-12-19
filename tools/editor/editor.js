// The YAML editor: line numbers, colours, folding, search and replace, completion of Kubernetes words, and mistakes marked while typing.
import { autocompletion, closeBrackets, closeBracketsKeymap, completeAnyWord, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { yaml, yamlLanguage } from '@codemirror/lang-yaml'
import { HighlightStyle, bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { lintGutter, lintKeymap, linter } from '@codemirror/lint'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { EditorState } from '@codemirror/state'
import { Decoration, EditorView, MatchDecorator, ViewPlugin, drawSelection, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { loadAll } from 'js-yaml'

const KEYS = 'apiVersion kind metadata name namespace labels annotations spec selector matchLabels replicas template containers initContainers image imagePullPolicy imagePullSecrets command args ports containerPort protocol env envFrom value valueFrom configMapKeyRef secretKeyRef configMapRef secretRef volumeMounts mountPath subPath readOnly volumes persistentVolumeClaim claimName configMap secret emptyDir resources requests limits cpu memory livenessProbe readinessProbe startupProbe httpGet tcpSocket exec path port initialDelaySeconds periodSeconds timeoutSeconds failureThreshold restartPolicy serviceAccountName securityContext runAsNonRoot runAsUser nodeSelector tolerations affinity strategy rollingUpdate maxSurge maxUnavailable type targetPort nodePort clusterIP rules host http paths pathType backend service number tls hosts secretName ingressClassName data stringData schedule jobTemplate concurrencyPolicy suspend backoffLimit accessModes storage storageClassName minReplicas maxReplicas scaleTargetRef metrics'.split(' ')
const KINDS = 'Deployment StatefulSet DaemonSet Service Ingress ConfigMap Secret Job CronJob PersistentVolumeClaim Namespace NetworkPolicy HorizontalPodAutoscaler ServiceAccount Role RoleBinding'.split(' ')
const known = (c) => {
  const line = c.state.doc.lineAt(c.pos), before = line.text.slice(0, c.pos - line.from), word = c.matchBefore(/\w+/)
  if (!word && !c.explicit) return null
  const from = word ? word.from : c.pos
  if (/^\s*kind:\s*\w*$/.test(before)) return { from, options: KINDS.map((label) => ({ label, type: 'type' })) }
  if (/^\s*(-\s+)?\w*$/.test(before)) return { from, options: KEYS.map((label) => ({ label, type: 'property', apply: label + ': ' })) }
  return null
}
const mistakes = linter((v) => {
  try { loadAll(v.state.doc.toString()); return [] } catch (e) {
    const at = Math.min(e.mark?.position ?? 0, v.state.doc.length), line = v.state.doc.lineAt(at)
    return [{ from: line.from, to: Math.max(line.to, line.from), severity: 'error', message: e.reason || e.message }]
  }
}, { delay: 350 })

/** The YAML grammar calls every plain value the same, so numbers, switches and kinds get their colours here. */
const paint = (regexp, css) => { const m = new MatchDecorator({ regexp, decoration: Decoration.mark({ class: css }) }); return ViewPlugin.fromClass(class { constructor(v) { this.marks = m.createDeco(v) } update(u) { this.marks = m.updateDeco(u, this.marks) } }, { decorations: (p) => p.marks }) }
const values = [paint(/(?<=[:-] +["']?)(?:true|false|null|~|-?\d[\d.]*(?:[mkMGT]i?|Ki|%|[smhd])?)(?=["']?\s*(?:#.*)?$)/g, 'cm-number'), paint(/(?<=^\s*(?:- )?kind: +)\S+/g, 'cm-kind')]

/** Colours come from the page, so light and dark need nothing here. */
const colours = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: 'var(--code-key)' },
  { tag: [tags.string, tags.content, tags.special(tags.string)], color: 'var(--code-text)' },
  { tag: [tags.number, tags.bool, tags.null, tags.keyword], color: 'var(--code-value)' },
  { tag: [tags.comment, tags.meta, tags.separator, tags.punctuation], color: 'var(--mute)' },
]))
const looks = EditorView.theme({
  '&': { height: '100%', fontSize: '13px', backgroundColor: 'transparent', color: 'var(--ink)' }, '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' }, '.cm-content': { caretColor: 'var(--ink)', padding: '10px 0' }, '.cm-cursor': { borderLeftColor: 'var(--ink)' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--mute)' }, '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--ink)' }, '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--soft) 60%, transparent)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--edge)' }, '.cm-selectionMatch': { backgroundColor: 'var(--soft)' },
  '.cm-searchMatch': { backgroundColor: 'var(--l2)', color: '#0b0d12' }, '.cm-number, .cm-number *': { color: 'var(--code-value)' }, '.cm-kind, .cm-kind *': { color: 'var(--code-kind)', fontWeight: '600' }, '.cm-foldPlaceholder': { backgroundColor: 'var(--soft)', border: 'none', color: 'var(--mute)', padding: '0 6px' },
  '.cm-panels': { backgroundColor: 'var(--soft)', color: 'var(--ink)', border: 'none' }, '.cm-panels-top': { borderBottom: '1px solid var(--edge)' }, '.cm-panel.cm-search': { padding: '8px 28px 8px 10px', fontFamily: 'inherit' },
  '.cm-textfield': { backgroundColor: 'var(--ground)', border: '1px solid var(--edge)', borderRadius: '4px', padding: '4px 8px', fontSize: '13px' }, '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--ground)', border: '1px solid var(--edge)', borderRadius: '4px', padding: '4px 10px', fontSize: '13px' },
  '.cm-tooltip': { backgroundColor: 'var(--ground)', border: '1px solid var(--edge)', borderRadius: '6px', color: 'var(--ink)', overflow: 'hidden' }, '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--press)', color: 'var(--onpress)' }, '.cm-diagnostic-error': { border: 'none', padding: '8px 12px' },
})

export function editor(parent, { value, readonly, label, onChange }) {
  return new EditorView({
    parent,
    state: EditorState.create({ doc: value, extensions: [
      lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(), drawSelection(), indentOnInput(), indentUnit.of('  '), bracketMatching(), closeBrackets(), highlightActiveLine(), highlightSelectionMatches(), search({ top: true }),
      yaml(), yamlLanguage.data.of({ autocomplete: known }), yamlLanguage.data.of({ autocomplete: completeAnyWord }), colours, values, looks, EditorView.contentAttributes.of({ 'aria-label': label }),
      ...(readonly ? [EditorState.readOnly.of(true)] : [autocompletion({ icons: false }), mistakes, lintGutter()]),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap, ...(readonly ? [] : [indentWithTab])]),
      EditorView.updateListener.of((u) => { if (u.docChanged) onChange?.(u.state.doc.toString()) }),
    ] }),
  })
}
