{{/* Sync waves: Argo CD applies one, and waits until all of it is healthy before the next.
     Data comes first (-5). Then each service takes three: migration, API, worker. */}}
{{- define "wave" -}}
argocd.argoproj.io/sync-wave: {{ . | quote }}
{{- end }}

{{/* repository:TAG@digest -> TAG */}}
{{- define "version" -}}
{{- regexReplaceAll "@.*$" . "" | splitList ":" | last -}}
{{- end }}

{{- define "podSecurity" -}}
automountServiceAccountToken: false
enableServiceLinks: false
securityContext:
  runAsNonRoot: true
  runAsUser: {{ . }}
  runAsGroup: {{ . }}
  fsGroup: {{ . }}
  seccompProfile: { type: RuntimeDefault }
{{- end }}

{{- define "containerSecurity" -}}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities: { drop: [ALL] }
{{- end }}

{{/* dict "secret" name "keys" list */}}
{{- define "secretEnv" -}}
{{- range .keys }}
- name: {{ . }}
  valueFrom: { secretKeyRef: { name: {{ $.secret }}, key: {{ . }} } }
{{- end }}
{{- end }}

{{/* Everything a backend service reads. dict "root" $ "name" name "mode" api|worker */}}
{{- define "serviceEnv" -}}
{{- $s := index .root.Values.services .name -}}
- { name: NODE_ENV, value: production }
- { name: RUN_MODE, value: {{ .mode }} }
- { name: PORT, value: {{ $s.port | quote }} }
- { name: METRICS_PORT, value: "9464" }
- { name: APP_VERSION, value: {{ include "version" (index .root.Values.images .name) | quote }} }
- { name: REDIS_URL, value: "redis://redis:6379" }
- { name: OTEL_EXPORTER_OTLP_ENDPOINT, value: "http://jaeger:4318" }
- { name: TRACE_SAMPLE_RATIO, value: {{ .root.Values.traceSampleRatio | quote }} }
# Below the memory limit. Node does not look at that, and would be killed before it cleans up
- { name: NODE_OPTIONS, value: "--max-old-space-size=160" }
{{- range $key, $value := $s.env }}
- { name: {{ $key }}, value: {{ tpl $value $.root | quote }} }
{{- end }}
{{ include "secretEnv" (dict "secret" .name "keys" $s.secrets) }}
{{- end }}

{{/* The pod of an API or a worker. dict "root" $ "name" name "mode" api|worker */}}
{{- define "servicePod" -}}
{{- $s := index .root.Values.services .name -}}
{{ include "podSecurity" 1000 }}
# Longer than SHUTDOWN_DEADLINE_MS (15 s), so a service can finish its work
terminationGracePeriodSeconds: 25
containers:
  - name: {{ .name }}
    image: {{ index .root.Values.images .name }}
    ports:
      - { name: http, containerPort: {{ $s.port }} }
      - { name: metrics, containerPort: 9464 }
    env:
      {{- include "serviceEnv" . | nindent 6 }}
    startupProbe:
      httpGet: { path: /livez, port: http }
      periodSeconds: 1
      failureThreshold: 60
    livenessProbe:
      httpGet: { path: /livez, port: http }
      periodSeconds: 10
      timeoutSeconds: 5
      failureThreshold: 3
    readinessProbe:
      httpGet: { path: /readyz, port: http }
      periodSeconds: 5
      timeoutSeconds: 5
      failureThreshold: 2
    resources:
      requests: { cpu: 25m, memory: 80Mi }
      limits: { cpu: "1", memory: {{ if eq .mode "worker" }}{{ $s.workerMemory | default "256Mi" }}{{ else }}256Mi{{ end }} }
    {{- include "containerSecurity" . | nindent 4 }}
    volumeMounts: [{ name: tmp, mountPath: /tmp }]
volumes: [{ name: tmp, emptyDir: {} }]
{{- end }}

{{/* A job whose name changes with its content, so it runs once per version. Finished ones are kept: going back to a
     version finds its job already done, and does not run old migrations against the newer database.
     dict "name" name "wave" n "pod" yaml */}}
{{- define "onceJob" -}}
apiVersion: batch/v1
kind: Job
metadata:
  name: {{ .name }}-{{ .pod | sha256sum | trunc 8 }}
  labels: { app: {{ .name }} }
  annotations:
    {{- include "wave" .wave | nindent 4 }}
    argocd.argoproj.io/sync-options: Prune=false
    argocd.argoproj.io/compare-options: IgnoreExtraneous
spec:
  backoffLimit: 2
  activeDeadlineSeconds: 300
  template:
    metadata:
      labels: { app: {{ .name }} }
    spec:
      restartPolicy: Never
      {{- .pod | nindent 6 }}
{{- end }}

{{- define "blueGreen" -}}
strategy:
  blueGreen:
    activeService: {{ .name }}
    previewService: {{ .name }}-preview
    autoPromotionEnabled: true
    scaleDownDelaySeconds: {{ .root.Values.release.keepOldSeconds }}
    abortScaleDownDelaySeconds: 30
    prePromotionAnalysis:
      templates: [{ templateName: preview-test }]
      args:
        - { name: service, value: {{ .name }} }
    postPromotionAnalysis:
      templates:
        - { templateName: live-traffic }
        {{- if ne .name "web" }}
        - { templateName: live-metrics }
        {{- end }}
      args:
        - { name: service, value: {{ .name }} }
        {{- if ne .name "web" }}
        - { name: version, value: {{ include "version" (index .root.Values.images .name) | quote }} }
        {{- end }}
{{- end }}
