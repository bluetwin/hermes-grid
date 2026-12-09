"""Hermes Grid: agent half.

The plugin is a page (desktop/plugin.js) plus read-only routes (dashboard/plugin_api.py, served at
/api/plugins/hermes-grid/*). It gives the agents nothing: no tools, hooks or middleware.
"""


def register(ctx):
    return None
