"""Finder presentation only; no AppleScript or changes to Finder preferences."""
import os

application = os.path.abspath(defines["app"])
format = "UDZO"
filesystem = "HFS+"
files = [application]
symlinks = {"Applications": "/Applications"}
background = "builtin-arrow"
icon_locations = {"CC Care.app": (140, 120), "Applications": (500, 120)}
window_rect = ((180, 180), (640, 280))
default_view = "icon-view"
include_icon_view_settings = True
include_list_view_settings = False
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
show_icon_preview = False
show_item_info = False
arrange_by = None
icon_size = 104
text_size = 13
label_pos = "bottom"
scroll_position = (0, 0)
