SpyOwl viewer runtime config (host folder mounted read-only at /spyowl-viewer-config).

Environment variable: SPYOWL_VIEWER_CONFIG_ROOT (default /spyowl-viewer-config in the viewer container).

Edit files here on the host; rebuild of the viewer image is not required. The viewer entrypoint documents this path at startup; a JSON consumer may be added later.
