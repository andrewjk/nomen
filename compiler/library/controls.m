#import <Cocoa/Cocoa.h>
#include <objc/message.h>
#include <objc/runtime.h>

static struct { long long (*code)(void *, void *, void *, long long, void *, void *, void *, void *, void *, void *, void *); void *env; } fast_back;
void fast_gui_start(void *to) { memcpy(&fast_back, to, 16); }
static long long fast_gui_call(long long what, void *grid, void *win, long long most) {
	return fast_back.code((void *)what, grid, win, most, 0, 0, 0, 0, 0, 0, fast_back.env);
}
struct Container;
struct Window;
typedef struct Container nm_Container;
typedef struct Window nm_Window;
struct _Tuple_int_int { long long _0, _1; };
typedef struct _Tuple_int_int nm__Tuple_int_int;
void nomen_layout_thunk(struct Container *grid, struct Window *win) { fast_gui_call(0, grid, win, 0); }
struct _Tuple_int_int nomen_scroll_measure(struct Container *grid, long long most) {
	long long size = fast_gui_call(1, grid, 0, most);
	struct _Tuple_int_int to = { size >> 32, size & 0xFFFFFFFF };
	return to;
}

#ifdef FAST_C
#define fast_ready()
#else
// (Nothing else finds the selectors in a program that no linker made.)
extern __attribute__((visibility("hidden"))) SEL fast_selectors[] __asm__("section$start$__DATA$__objc_selrefs");
extern __attribute__((visibility("hidden"))) SEL fast_selectors_end[] __asm__("section$end$__DATA$__objc_selrefs");
static int fast_is_ready = 0;
static void fast_make_ready(void) {
	fast_is_ready = 1;
	for (SEL *at = fast_selectors; at < fast_selectors_end; at++) *at = sel_registerName((const char *)*at);
}
#define fast_ready() do { if (!fast_is_ready) fast_make_ready(); } while (0)
#endif
struct Alert { unsigned long long handle; };
struct FrameEvents { long long click; long long click_x; long long click_y; long long mouse_button; long long mouse_click_count; long long mouse_modifiers; long long scroll_dx; long long scroll_dy; long long key_code; long long key_modifiers; unsigned char key_repeat; long long key_up_code; long long mouse_x; long long mouse_y; long long dt; unsigned char resized; long long width; long long height; };
struct Button { unsigned long long handle; };
struct CanvasEvent { long long kind; double x; double y; long long button; long long clicks; long long modifiers; long long key_code; unsigned char repeat; nomen_string text; nomen_string base_text; double dx; double dy; };
struct Canvas { unsigned long long handle; };
struct CheckBox { unsigned long long handle; };
struct Clipboard { };
struct Rgb { long long red; long long green; long long blue; };
struct ColorPicker { unsigned long long handle; };
struct ComboBox { unsigned long long handle; };
struct Container { };
struct DatePicker { unsigned long long handle; };
struct Font { unsigned long long regular; unsigned long long bold; unsigned long long italic; unsigned long long bold_italic; double point_size; double cell_w; double cell_h; double ascent_pt; double advance; };
struct Form { };
struct Size { long long width; long long height; };
struct Frame { long long x; long long y; long long width; long long height; };
struct Insets { long long top; long long right; long long bottom; long long left; };
struct BoxConstraints { long long min_width; long long min_height; long long max_width; long long max_height; };
struct GroupBox { unsigned long long handle; };
struct ImageView { unsigned long long handle; };
struct Layout { };
struct LayoutParams { };
struct LevelIndicator { unsigned long long handle; };
struct ListView { unsigned long long handle; unsigned long long table; };
struct Menu { unsigned long long handle; };
struct NumberInput { };
struct OtpInput { };
struct OutlineView { unsigned long long handle; unsigned long long tree; };
struct Pagination { };
struct PopSize { long long width; long long height; };
struct Popover { unsigned long long handle; };
struct Progress { unsigned long long handle; };
struct Radio { unsigned long long handle; };
struct Scrollable { unsigned long long handle; unsigned long long doc; };
struct SearchField { unsigned long long handle; };
struct SecureField { unsigned long long handle; };
struct Segmented { unsigned long long handle; };
struct Select { unsigned long long handle; };
struct Separator { unsigned long long handle; };
struct Sheet { unsigned long long handle; unsigned long long host; };
struct Slider { unsigned long long handle; };
struct Spinner { unsigned long long handle; unsigned char spinning; };
struct SplitView { unsigned long long handle; };
struct Stepper { unsigned long long handle; };
struct Switch { unsigned long long handle; };
struct Table { unsigned long long handle; unsigned long long table; };
struct Tabs { unsigned long long handle; };
struct TerminalView { unsigned long long handle; };
struct Text { unsigned long long handle; };
struct TextBox { unsigned long long handle; };
struct TextView { unsigned long long handle; };
struct Toggle { unsigned long long handle; };
struct Toolbar { unsigned long long handle; };
struct Window { unsigned long long handle; };

void fast_gui_Alert_init(struct Alert *self);
long long fast_gui_Alert_button_count(struct Alert *self);
long long fast_gui_Alert_run(struct Alert *self);
void fast_gui_Alert_destroy(struct Alert *self);
void fast_gui_Button_set_frame(struct Button *self, long long x, long long y, long long width, long long height);
void fast_gui_Button_set_hidden(struct Button *self, long long hidden);
long long fast_gui_Button_is_hidden(struct Button *self);
void fast_gui_Button_destroy(struct Button *self);
unsigned long long fast_gui_Canvas_create(unsigned long long window);
void fast_gui_Canvas_set_frame(struct Canvas *self, long long x, long long y, long long width, long long height);
long long fast_gui_Canvas_width(struct Canvas *self);
long long fast_gui_Canvas_height(struct Canvas *self);
long long fast_gui_Canvas_take_resized(struct Canvas *self);
void fast_gui_Canvas_fill_rect(struct Canvas *self, double x, double y, double width, double height, long long rgb);
void fast_gui_Canvas_invalidate(struct Canvas *self);
void fast_gui_Canvas_invalidate_rect(struct Canvas *self, double x, double y, double width, double height);
void fast_gui_Canvas_focus(struct Canvas *self);
long long fast_gui_Canvas_is_focused(struct Canvas *self);
long long fast_gui_Canvas_pixel(struct Canvas *self, long long x, long long y);
long long fast_gui_Canvas_next_event(unsigned long long handle);
long long fast_gui_Canvas_event_int(unsigned long long handle, long long which);
double fast_gui_Canvas_event_float(unsigned long long handle, long long which);
void fast_gui_Canvas_destroy(struct Canvas *self);
void fast_gui_CheckBox_init(struct CheckBox *self, struct Window *window);
void fast_gui_CheckBox_set_frame(struct CheckBox *self, long long x, long long y, long long width, long long height);
void fast_gui_CheckBox_set_checked(struct CheckBox *self, long long checked);
long long fast_gui_CheckBox_is_checked(struct CheckBox *self);
void fast_gui_CheckBox_set_hidden(struct CheckBox *self, long long hidden);
void fast_gui_CheckBox_destroy(struct CheckBox *self);
void fast_gui_ColorPicker_init(struct ColorPicker *self, struct Window *window);
void fast_gui_ColorPicker_set_frame(struct ColorPicker *self, long long x, long long y, long long width, long long height);
void fast_gui_ColorPicker_set_rgb(struct ColorPicker *self, long long red, long long green, long long blue);
void fast_gui_ColorPicker_set_hidden(struct ColorPicker *self, long long hidden);
void fast_gui_ColorPicker_destroy(struct ColorPicker *self);
void fast_gui_ComboBox_init(struct ComboBox *self, struct Window *window);
void fast_gui_ComboBox_set_frame(struct ComboBox *self, long long x, long long y, long long width, long long height);
void fast_gui_ComboBox_remove_all(struct ComboBox *self);
long long fast_gui_ComboBox_item_count(struct ComboBox *self);
long long fast_gui_ComboBox_selected_index(struct ComboBox *self);
long long fast_gui_ComboBox_take_select(struct ComboBox *self);
void fast_gui_ComboBox_set_selected(struct ComboBox *self, long long index);
void fast_gui_ComboBox_set_hidden(struct ComboBox *self, long long hidden);
void fast_gui_ComboBox_destroy(struct ComboBox *self);
long long fast_gui_is_visible(unsigned long long handle);
void fast_gui_apply_frame(unsigned long long handle, long long x, long long y, long long w, long long h, long long content_w, long long content_h, long long flex);
void fast_gui_Container_set_resize_callback(struct Container *self, struct Window *win);
void fast_gui_Container_arm_resize_delegate(struct Window *win);
void fast_gui_Container_set_document(struct Container *self, unsigned long long sv, unsigned long long doc);
void fast_gui_Container_set_pane(struct Container *self, unsigned long long pane_handle);
long long fast_gui_Container_take_right_click(void);
long long fast_gui_Container_take_mouse_down(void);
long long fast_gui_Container_take_double_click(void);
long long fast_gui_Container_take_key_down(void);
long long fast_gui_Container_take_key_up(void);
long long fast_gui_Container_take_mouse_move(void);
long long fast_gui_Container_take_resize(void);
void fast_gui_nomen_scroll_thunk(struct Container *grid, unsigned long long sv, unsigned long long doc, struct Window *win, long long first);
void nomen_scroll_thunk(struct Container *grid, unsigned long long sv, unsigned long long doc, struct Window *win, long long first);
void fast_gui_nomen_control_arm_clicks(unsigned long long handle);
void nomen_control_arm_clicks(unsigned long long handle);
long long fast_gui_nomen_control_take_click(unsigned long long handle);
long long nomen_control_take_click(unsigned long long handle);
void fast_gui_nomen_control_arm_selects(unsigned long long handle);
void nomen_control_arm_selects(unsigned long long handle);
void fast_gui_nomen_control_arm_submits(unsigned long long handle);
void nomen_control_arm_submits(unsigned long long handle);
long long fast_gui_nomen_control_take_select(unsigned long long handle);
long long nomen_control_take_select(unsigned long long handle);
void fast_gui_DatePicker_init(struct DatePicker *self, struct Window *window);
void fast_gui_DatePicker_set_frame(struct DatePicker *self, long long x, long long y, long long width, long long height);
void fast_gui_DatePicker_set_time(struct DatePicker *self, long long seconds);
long long fast_gui_DatePicker_time(struct DatePicker *self);
void fast_gui_DatePicker_set_hidden(struct DatePicker *self, long long hidden);
void fast_gui_DatePicker_destroy(struct DatePicker *self);
double fast_gui_Font_metric(unsigned long long font, long long which);
void fast_gui_GroupBox_set_frame(struct GroupBox *self, long long x, long long y, long long width, long long height);
long long fast_gui_GroupBox_box_type(struct GroupBox *self);
void fast_gui_GroupBox_set_hidden(struct GroupBox *self, long long hidden);
void fast_gui_GroupBox_destroy(struct GroupBox *self);
void fast_gui_ImageView_init(struct ImageView *self, struct Window *window);
void fast_gui_ImageView_set_frame(struct ImageView *self, long long x, long long y, long long width, long long height);
long long fast_gui_ImageView_has_image(struct ImageView *self);
void fast_gui_ImageView_set_hidden(struct ImageView *self, long long hidden);
void fast_gui_ImageView_destroy(struct ImageView *self);
void fast_gui_LevelIndicator_init(struct LevelIndicator *self, struct Window *window);
void fast_gui_LevelIndicator_set_frame(struct LevelIndicator *self, long long x, long long y, long long width, long long height);
void fast_gui_LevelIndicator_set_style(struct LevelIndicator *self, long long style);
void fast_gui_LevelIndicator_set_max(struct LevelIndicator *self, double max);
void fast_gui_LevelIndicator_set_value(struct LevelIndicator *self, double value);
double fast_gui_LevelIndicator_value(struct LevelIndicator *self);
double fast_gui_LevelIndicator_max(struct LevelIndicator *self);
void fast_gui_LevelIndicator_set_hidden(struct LevelIndicator *self, long long hidden);
void fast_gui_LevelIndicator_destroy(struct LevelIndicator *self);
void fast_gui_ListView_init(struct ListView *self, struct Window *window);
void fast_gui_ListView_remove_row(struct ListView *self, long long index);
void fast_gui_ListView_clear(struct ListView *self);
long long fast_gui_ListView_row_count(void);
long long fast_gui_ListView_selected_row(struct ListView *self);
long long fast_gui_ListView_take_select(struct ListView *self);
void fast_gui_ListView_select_row(struct ListView *self, long long index);
void fast_gui_ListView_set_hidden(struct ListView *self, long long hidden);
void fast_gui_ListView_set_frame(struct ListView *self, long long x, long long y, long long width, long long height);
void fast_gui_ListView_destroy(struct ListView *self);
void fast_gui_Menu_init(struct Menu *self);
void fast_gui_Menu_add_separator(struct Menu *self);
void fast_gui_Menu_attach(struct Menu *self, unsigned long long handle);
long long fast_gui_Menu_item_count(struct Menu *self);
long long fast_gui_Menu_clicked_item(void);
long long fast_gui_Menu_take_item_select(void);
long long fast_gui_Menu_selected_item(void);
void fast_gui_Menu_destroy(struct Menu *self);
void fast_gui_OutlineView_init(struct OutlineView *self, struct Window *window);
void fast_gui_OutlineView_set_expanded(struct OutlineView *self, long long index, long long expanded);
long long fast_gui_OutlineView_count(void);
long long fast_gui_OutlineView_selected_row(struct OutlineView *self);
long long fast_gui_OutlineView_take_select(struct OutlineView *self);
void fast_gui_OutlineView_set_hidden(struct OutlineView *self, long long hidden);
void fast_gui_OutlineView_set_frame(struct OutlineView *self, long long x, long long y, long long width, long long height);
void fast_gui_OutlineView_destroy(struct OutlineView *self);
void fast_gui_Popover_init(struct Popover *self, struct Window *window);
void fast_gui_Popover_set_content_size(struct Popover *self, long long width, long long height);
void fast_gui_Popover_show(struct Popover *self, unsigned long long anchor);
void fast_gui_Popover_dismiss(struct Popover *self);
long long fast_gui_Popover_is_shown(struct Popover *self);
void fast_gui_Popover_destroy(struct Popover *self);
void fast_gui_Progress_init(struct Progress *self, struct Window *window);
void fast_gui_Progress_set_frame(struct Progress *self, long long x, long long y, long long width, long long height);
void fast_gui_Progress_set_value(struct Progress *self, double value);
double fast_gui_Progress_value(struct Progress *self);
void fast_gui_Progress_set_indeterminate(struct Progress *self, long long indeterminate);
long long fast_gui_Progress_is_indeterminate(struct Progress *self);
void fast_gui_Progress_set_hidden(struct Progress *self, long long hidden);
void fast_gui_Progress_destroy(struct Progress *self);
void fast_gui_Radio_set_frame(struct Radio *self, long long x, long long y, long long width, long long height);
void fast_gui_Radio_set_checked(struct Radio *self, long long checked);
long long fast_gui_Radio_is_checked(struct Radio *self);
void fast_gui_Radio_set_hidden(struct Radio *self, long long hidden);
void fast_gui_Radio_destroy(struct Radio *self);
void fast_gui_Scrollable_init(struct Scrollable *self, struct Window *window);
void fast_gui_Scrollable_set_content_size(struct Scrollable *self, long long width, long long height);
void fast_gui_Scrollable_scroll_to_top(struct Scrollable *self);
long long fast_gui_Scrollable_scroll_offset_y(struct Scrollable *self);
void fast_gui_Scrollable_scroll_to_bottom(struct Scrollable *self);
void fast_gui_Scrollable_set_hidden(struct Scrollable *self, long long hidden);
void fast_gui_Scrollable_set_frame(struct Scrollable *self, long long x, long long y, long long width, long long height);
void fast_gui_Scrollable_destroy(struct Scrollable *self);
long long fast_gui_Scrollable_take_scroll(void);
void fast_gui_SearchField_init(struct SearchField *self, struct Window *window);
void fast_gui_SearchField_set_frame(struct SearchField *self, long long x, long long y, long long width, long long height);
long long fast_gui_SearchField_take_submit(struct SearchField *self);
void fast_gui_SearchField_destroy(struct SearchField *self);
void fast_gui_SecureField_init(struct SecureField *self, struct Window *window);
void fast_gui_SecureField_set_frame(struct SecureField *self, long long x, long long y, long long width, long long height);
long long fast_gui_SecureField_take_submit(struct SecureField *self);
void fast_gui_SecureField_destroy(struct SecureField *self);
void fast_gui_Segmented_init(struct Segmented *self, struct Window *window, long long count);
void fast_gui_Segmented_set_frame(struct Segmented *self, long long x, long long y, long long width, long long height);
void fast_gui_Segmented_set_selected(struct Segmented *self, long long index);
long long fast_gui_Segmented_selected_index(struct Segmented *self);
long long fast_gui_Segmented_take_select(struct Segmented *self);
long long fast_gui_Segmented_count(struct Segmented *self);
void fast_gui_Segmented_set_hidden(struct Segmented *self, long long hidden);
void fast_gui_Segmented_destroy(struct Segmented *self);
void fast_gui_Select_init(struct Select *self, struct Window *window);
void fast_gui_Select_set_frame(struct Select *self, long long x, long long y, long long width, long long height);
void fast_gui_Select_clear_items(struct Select *self);
void fast_gui_Select_select_index(struct Select *self, long long index);
long long fast_gui_Select_selected_index(struct Select *self);
long long fast_gui_Select_take_select(struct Select *self);
long long fast_gui_Select_count(struct Select *self);
void fast_gui_Select_set_hidden(struct Select *self, long long hidden);
void fast_gui_Select_destroy(struct Select *self);
void fast_gui_Separator_init(struct Separator *self, struct Window *window);
void fast_gui_Separator_set_frame(struct Separator *self, long long x, long long y, long long width, long long height);
long long fast_gui_Separator_box_type(struct Separator *self);
void fast_gui_Separator_set_hidden(struct Separator *self, long long hidden);
void fast_gui_Separator_destroy(struct Separator *self);
void fast_gui_Sheet_init(struct Sheet *self, struct Window *window, long long width, long long height);
void fast_gui_Sheet_present(struct Sheet *self);
void fast_gui_Sheet_dismiss(struct Sheet *self);
long long fast_gui_Sheet_is_presented(struct Sheet *self);
void fast_gui_Sheet_destroy(struct Sheet *self);
void fast_gui_Slider_init(struct Slider *self, struct Window *window, double min, double max);
void fast_gui_Slider_set_frame(struct Slider *self, long long x, long long y, long long width, long long height);
void fast_gui_Slider_set_min(struct Slider *self, double min);
void fast_gui_Slider_set_max(struct Slider *self, double max);
void fast_gui_Slider_set_value(struct Slider *self, double value);
double fast_gui_Slider_value(struct Slider *self);
void fast_gui_Slider_set_hidden(struct Slider *self, long long hidden);
void fast_gui_Slider_destroy(struct Slider *self);
void fast_gui_Spinner_init(struct Spinner *self, struct Window *window);
void fast_gui_Spinner_set_frame(struct Spinner *self, long long x, long long y, long long width, long long height);
void fast_gui_Spinner_start(struct Spinner *self);
void fast_gui_Spinner_stop(struct Spinner *self);
void fast_gui_Spinner_set_hidden(struct Spinner *self, long long hidden);
void fast_gui_Spinner_destroy(struct Spinner *self);
void fast_gui_SplitView_init(struct SplitView *self, struct Window *window, long long count, long long vertical);
long long fast_gui_SplitView_count(struct SplitView *self);
void fast_gui_SplitView_set_position(struct SplitView *self, double position, long long divider);
double fast_gui_SplitView_position(struct SplitView *self);
void fast_gui_SplitView_set_hidden(struct SplitView *self, long long hidden);
void fast_gui_SplitView_set_frame(struct SplitView *self, long long x, long long y, long long width, long long height);
void fast_gui_SplitView_destroy(struct SplitView *self);
void fast_gui_Stepper_init(struct Stepper *self, struct Window *window);
void fast_gui_Stepper_set_frame(struct Stepper *self, long long x, long long y, long long width, long long height);
void fast_gui_Stepper_set_min(struct Stepper *self, double min);
void fast_gui_Stepper_set_max(struct Stepper *self, double max);
void fast_gui_Stepper_set_increment(struct Stepper *self, double increment);
void fast_gui_Stepper_set_value(struct Stepper *self, double value);
double fast_gui_Stepper_value(struct Stepper *self);
void fast_gui_Stepper_set_hidden(struct Stepper *self, long long hidden);
void fast_gui_Stepper_destroy(struct Stepper *self);
void fast_gui_Switch_init(struct Switch *self, struct Window *window);
void fast_gui_Switch_set_frame(struct Switch *self, long long x, long long y, long long width, long long height);
void fast_gui_Switch_set_checked(struct Switch *self, long long checked);
long long fast_gui_Switch_is_checked(struct Switch *self);
void fast_gui_Switch_set_hidden(struct Switch *self, long long hidden);
void fast_gui_Switch_destroy(struct Switch *self);
void fast_gui_Table_init(struct Table *self, struct Window *window, long long cols);
void fast_gui_Table_add_row(struct Table *self);
void fast_gui_Table_remove_row(struct Table *self, long long index);
void fast_gui_Table_clear(struct Table *self);
long long fast_gui_Table_row_count(void);
long long fast_gui_Table_col_count(void);
long long fast_gui_Table_selected_row(struct Table *self);
long long fast_gui_Table_take_select(struct Table *self);
void fast_gui_Table_select_row(struct Table *self, long long index);
void fast_gui_Table_set_hidden(struct Table *self, long long hidden);
void fast_gui_Table_set_frame(struct Table *self, long long x, long long y, long long width, long long height);
void fast_gui_Table_destroy(struct Table *self);
void fast_gui_Tabs_init(struct Tabs *self, struct Window *window, long long count);
void fast_gui_Tabs_set_selected(struct Tabs *self, long long index);
long long fast_gui_Tabs_selected_index(struct Tabs *self);
long long fast_gui_Tabs_take_select(struct Tabs *self);
long long fast_gui_Tabs_count(struct Tabs *self);
void fast_gui_Tabs_set_hidden(struct Tabs *self, long long hidden);
void fast_gui_Tabs_set_frame(struct Tabs *self, long long x, long long y, long long width, long long height);
void fast_gui_Tabs_destroy(struct Tabs *self);
void fast_gui_Text_init(struct Text *self, struct Window *window);
void fast_gui_Text_set_bold(struct Text *self, long long bold);
void fast_gui_Text_set_frame(struct Text *self, long long x, long long y, long long width, long long height);
void fast_gui_Text_destroy(struct Text *self);
void fast_gui_TextBox_init(struct TextBox *self, struct Window *window);
void fast_gui_TextBox_set_frame(struct TextBox *self, long long x, long long y, long long width, long long height);
long long fast_gui_TextBox_take_submit(struct TextBox *self);
void fast_gui_TextBox_destroy(struct TextBox *self);
void fast_gui_TextView_init(struct TextView *self, struct Window *window);
void fast_gui_TextView_set_frame(struct TextView *self, long long x, long long y, long long width, long long height);
void fast_gui_TextView_destroy(struct TextView *self);
void fast_gui_Toggle_set_frame(struct Toggle *self, long long x, long long y, long long width, long long height);
void fast_gui_Toggle_set_checked(struct Toggle *self, long long checked);
long long fast_gui_Toggle_is_checked(struct Toggle *self);
void fast_gui_Toggle_set_hidden(struct Toggle *self, long long hidden);
void fast_gui_Toggle_destroy(struct Toggle *self);
void fast_gui_Toolbar_init(struct Toolbar *self, struct Window *window, long long count);
long long fast_gui_Toolbar_count(struct Toolbar *self);
long long fast_gui_Toolbar_clicked_item(void);
long long fast_gui_Toolbar_take_item_select(void);
long long fast_gui_Toolbar_selected_item(void);
void fast_gui_Toolbar_destroy(struct Toolbar *self);
void fast_gui_Window_show(struct Window *self);
void fast_gui_Window_run(void);
long long fast_gui_Window_process_events(void);
long long fast_gui_Window_is_visible(struct Window *self);
long long fast_gui_Window_click_x(void);
long long fast_gui_Window_click_y(void);
long long fast_gui_Window_mouse_button(void);
long long fast_gui_Window_mouse_click_count(void);
long long fast_gui_Window_mouse_modifiers(void);
long long fast_gui_Window_scroll_dx(void);
long long fast_gui_Window_scroll_dy(void);
long long fast_gui_Window_key_code(void);
long long fast_gui_Window_key_modifiers(void);
long long fast_gui_Window_key_repeat(void);
long long fast_gui_Window_key_up_code(void);
long long fast_gui_Window_mouse_x(void);
long long fast_gui_Window_mouse_y(void);
long long fast_gui_Window_dt(void);
void fast_gui_Window_stamp_resize(long long on, long long w, long long h);
long long fast_gui_Window_resize_width(void);
long long fast_gui_Window_resize_height(void);
long long fast_gui_Window_close_pending(void);
void fast_gui_Window_clear_close_pending(void);
long long fast_gui_Window_quit_requested(void);
void fast_gui_Window_set_quit_flag(void);
long long fast_gui_Window_reopen_flag(void);
long long fast_gui_Window_quit_flag(void);
long long fast_gui_Window_content_width(struct Window *self);
long long fast_gui_Window_content_height(struct Window *self);
void fast_gui_Window_set_size(struct Window *self, long long width, long long height);
void fast_gui_Window_set_content(struct Window *self, struct Container *grid);
void fast_gui_Window_relayout(struct Window *self, long long first);
void fast_gui_Window_arm_mouse_moves(struct Window *self);
void fast_gui_Window_close(struct Window *self);
void fast_gui_Window_wait_for_events(long long max_ms);
void fast_gui_Window_run_continuously(void);
void fast_gui_Window_watch_fd(long long fd);
void fast_gui_Window_unwatch_fd(long long fd);
void fast_gui_Window_wake(void);
void fast_gui_Window_set_frame(struct Window *self, long long x, long long y, long long width, long long height);
void fast_gui_Window_destroy(struct Window *self);
void fast_gui_nomen_window_focus_poll(unsigned long long window);
void nomen_window_focus_poll(unsigned long long window);
long long fast_gui_nomen_window_had_right_click(void);
long long nomen_window_had_right_click(void);
long long fast_gui_nomen_control_take_focus(unsigned long long handle);
long long nomen_control_take_focus(unsigned long long handle);
long long fast_gui_nomen_control_take_blur(unsigned long long handle);
long long nomen_control_take_blur(unsigned long long handle);
long long fast_gui_nomen_control_take_input(unsigned long long handle);
long long nomen_control_take_input(unsigned long long handle);
void fast_gui_nomen_window_clicks_init(unsigned long long handle);
void nomen_window_clicks_init(unsigned long long handle);

// One queued input event (see CanvasEvent).
typedef struct {
	int kind;
	double x, y, dx, dy;
	int button, clicks, mods, key_code, repeat;
	char *text;
	char *base;
} NomenCanvasEvent;

// Everything a canvas view holds besides the view: the backing bitmap
// (in points, top-left origin, at `scale` pixels per point), the
// graphics context AppKit draws text through, and the input queue.
typedef struct {
	CGContextRef ctx;
	id gctx;
	long pw, ph;
	double scale;
	long width, height;
	int resized;
	NomenCanvasEvent *q;
	long q_head, q_len, q_cap;
	NomenCanvasEvent cur;
} NomenCanvasState;

static ptrdiff_t nomen_canvas_state_offset = -1;

static NomenCanvasState *nomen_canvas_state(id view) {
	if (!view || nomen_canvas_state_offset < 0) return NULL;
	return *(NomenCanvasState **)((char *)view + nomen_canvas_state_offset);
}

static void nomen_canvas_event_free(NomenCanvasEvent *e) {
	(free)(e->text);
	(free)(e->base);
	e->text = NULL;
	e->base = NULL;
}

static NomenCanvasEvent *nomen_canvas_push(id view, int kind) {
	NomenCanvasState *s = nomen_canvas_state(view);
	if (!s) return NULL;
	if (s->q_len == s->q_cap) {
		long cap = s->q_cap ? s->q_cap * 2 : 64;
		NomenCanvasEvent *q = (calloc)((size_t)cap, sizeof(NomenCanvasEvent));
		for (long i = 0; i < s->q_len; i++) q[i] = s->q[(s->q_head + i) % s->q_cap];
		(free)(s->q);
		s->q = q;
		s->q_cap = cap;
		s->q_head = 0;
	}
	NomenCanvasEvent *e = &s->q[(s->q_head + s->q_len) % s->q_cap];
	memset(e, 0, sizeof(*e));
	e->kind = kind;
	e->key_code = -1;
	s->q_len++;
	return e;
}

static char *nomen_canvas_utf8(NSString *str) {
	const char *p = str ? [str UTF8String] : "";
	return (strdup)(p ? p : "");
}

static int nomen_canvas_mods(NSEvent *ev) {
	return (int)([ev modifierFlags] & 0xFFFF0000ULL);
}

static void nomen_canvas_mouse(id self, NSEvent *ev, int kind) {
	NSPoint p = [(NSView *)self convertPoint:[ev locationInWindow] fromView:nil];
	NomenCanvasEvent *e = nomen_canvas_push(self, kind);
	if (!e) return;
	e->x = p.x;
	e->y = p.y;
	e->button = (int)[ev buttonNumber] + 1;
	e->clicks = kind == 2 ? (int)[ev clickCount] : 0;
	e->mods = nomen_canvas_mods(ev);
}

static BOOL nomen_canvas_yes(id self, SEL cmd) {
	(void)self; (void)cmd;
	return YES;
}

static void nomen_canvas_mouse_down(id self, SEL cmd, NSEvent *ev) {
	(void)cmd;
	[[(NSView *)self window] makeFirstResponder:self];
	nomen_canvas_mouse(self, ev, 2);
}

static void nomen_canvas_mouse_dragged(id self, SEL cmd, NSEvent *ev) {
	(void)cmd;
	nomen_canvas_mouse(self, ev, 3);
}

static void nomen_canvas_mouse_up(id self, SEL cmd, NSEvent *ev) {
	(void)cmd;
	nomen_canvas_mouse(self, ev, 4);
}

static void nomen_canvas_scroll(id self, SEL cmd, NSEvent *ev) {
	(void)cmd;
	NSPoint p = [(NSView *)self convertPoint:[ev locationInWindow] fromView:nil];
	NomenCanvasEvent *e = nomen_canvas_push(self, 5);
	if (!e) return;
	// Precise (trackpad) deltas are already in points; a wheel's are
	// in lines, roughly 10 points each.
	double k = [ev hasPreciseScrollingDeltas] ? 1.0 : 10.0;
	e->x = p.x;
	e->y = p.y;
	e->dx = -[ev scrollingDeltaX] * k;
	e->dy = [ev scrollingDeltaY] * k;
	e->mods = nomen_canvas_mods(ev);
}

static void nomen_canvas_key_down(id self, SEL cmd, NSEvent *ev) {
	(void)cmd;
	NomenCanvasEvent *e = nomen_canvas_push(self, 1);
	if (!e) return;
	e->key_code = (int)[ev keyCode];
	e->mods = nomen_canvas_mods(ev);
	e->repeat = [ev isARepeat] ? 1 : 0;
	e->text = nomen_canvas_utf8([ev characters]);
	e->base = nomen_canvas_utf8([ev charactersIgnoringModifiers]);
}

// A key the app menu claims (Command-C, Command-V, Command-A, ...)
// reaches the first responder as an action instead of a key-down:
// queue it as the key press it was.
static void nomen_canvas_menu_key(id self, const char *letter, int key_code) {
	NomenCanvasEvent *e = nomen_canvas_push(self, 1);
	if (!e) return;
	e->key_code = key_code;
	e->mods = 0x100000;
	e->text = (strdup)(letter);
	e->base = (strdup)(letter);
}

static void nomen_canvas_copy(id self, SEL cmd, id sender) {
	(void)cmd; (void)sender;
	nomen_canvas_menu_key(self, "c", 8);
}

static void nomen_canvas_paste(id self, SEL cmd, id sender) {
	(void)cmd; (void)sender;
	nomen_canvas_menu_key(self, "v", 9);
}

static void nomen_canvas_select_all(id self, SEL cmd, id sender) {
	(void)cmd; (void)sender;
	nomen_canvas_menu_key(self, "a", 0);
}

static void nomen_canvas_draw_rect(id self, SEL cmd, NSRect dirty) {
	(void)cmd; (void)dirty;
	NomenCanvasState *s = nomen_canvas_state(self);
	if (!s || !s->ctx) return;
	CGContextRef g = [[NSGraphicsContext currentContext] CGContext];
	CGImageRef img = CGBitmapContextCreateImage(s->ctx);
	if (!img) return;
	CGContextSaveGState(g);
	CGContextSetInterpolationQuality(g, kCGInterpolationNone);
	// The view is flipped (y down); an image draws bottom-up, so flip it back.
	double h = (double)s->ph / s->scale;
	CGContextTranslateCTM(g, 0, h);
	CGContextScaleCTM(g, 1, -1);
	CGContextDrawImage(g, CGRectMake(0, 0, (double)s->pw / s->scale, h), img);
	CGContextRestoreGState(g);
	CGImageRelease(img);
}

// Free what the view holds besides itself. Canvas's destroy calls it
// directly — AppKit may keep the view (autoreleased) past the owner —
// and -dealloc calls it for a view that goes some other way.
static void nomen_canvas_free_state(id view) {
	NomenCanvasState *s = nomen_canvas_state(view);
	if (!s) return;
	if (s->ctx) CGContextRelease(s->ctx);
	[s->gctx release];
	for (long i = 0; i < s->q_len; i++) {
		nomen_canvas_event_free(&s->q[(s->q_head + i) % s->q_cap]);
	}
	(free)(s->q);
	nomen_canvas_event_free(&s->cur);
	(free)(s);
	*(NomenCanvasState **)((char *)view + nomen_canvas_state_offset) = NULL;
}

static void nomen_canvas_dealloc(id self, SEL cmd) {
	nomen_canvas_free_state(self);
	struct objc_super sup = { self, [NSView class] };
	((void (*)(struct objc_super *, SEL))objc_msgSendSuper)(&sup, cmd);
}

static Class nomen_canvas_class(void) {
	Class c = objc_getClass("NomenCanvasView");
	if (c) return c;
	c = objc_allocateClassPair([NSView class], "NomenCanvasView", 0);
	class_addIvar(c, "nomen_state", sizeof(void *), (uint8_t)log2(sizeof(void *)), "^v");
	class_addMethod(c, @selector(isFlipped), (IMP)nomen_canvas_yes, "c@:");
	class_addMethod(c, @selector(isOpaque), (IMP)nomen_canvas_yes, "c@:");
	class_addMethod(c, @selector(acceptsFirstResponder), (IMP)nomen_canvas_yes, "c@:");
	class_addMethod(c, @selector(acceptsFirstMouse:), (IMP)nomen_canvas_yes, "c@:@");
	class_addMethod(c, @selector(drawRect:), (IMP)nomen_canvas_draw_rect, "v@:{CGRect={CGPoint=dd}{CGSize=dd}}");
	class_addMethod(c, @selector(mouseDown:), (IMP)nomen_canvas_mouse_down, "v@:@");
	class_addMethod(c, @selector(rightMouseDown:), (IMP)nomen_canvas_mouse_down, "v@:@");
	class_addMethod(c, @selector(otherMouseDown:), (IMP)nomen_canvas_mouse_down, "v@:@");
	class_addMethod(c, @selector(mouseDragged:), (IMP)nomen_canvas_mouse_dragged, "v@:@");
	class_addMethod(c, @selector(rightMouseDragged:), (IMP)nomen_canvas_mouse_dragged, "v@:@");
	class_addMethod(c, @selector(otherMouseDragged:), (IMP)nomen_canvas_mouse_dragged, "v@:@");
	class_addMethod(c, @selector(mouseUp:), (IMP)nomen_canvas_mouse_up, "v@:@");
	class_addMethod(c, @selector(rightMouseUp:), (IMP)nomen_canvas_mouse_up, "v@:@");
	class_addMethod(c, @selector(otherMouseUp:), (IMP)nomen_canvas_mouse_up, "v@:@");
	class_addMethod(c, @selector(scrollWheel:), (IMP)nomen_canvas_scroll, "v@:@");
	class_addMethod(c, @selector(keyDown:), (IMP)nomen_canvas_key_down, "v@:@");
	class_addMethod(c, @selector(copy:), (IMP)nomen_canvas_copy, "v@:@");
	class_addMethod(c, @selector(paste:), (IMP)nomen_canvas_paste, "v@:@");
	class_addMethod(c, @selector(selectAll:), (IMP)nomen_canvas_select_all, "v@:@");
	class_addMethod(c, @selector(dealloc), (IMP)nomen_canvas_dealloc, "v@:");
	objc_registerClassPair(c);
	nomen_canvas_state_offset = ivar_getOffset(class_getInstanceVariable(c, "nomen_state"));
	return c;
}

// Make the bitmap match the view's size and the window's scale, keeping
// what was drawn (at the top left). Returns the state, NULL for no view.
static NomenCanvasState *nomen_canvas_backing(id view) {
	NomenCanvasState *s = nomen_canvas_state(view);
	if (!s) return NULL;
	NSRect b = [(NSView *)view bounds];
	long w = (long)ceil(b.size.width), h = (long)ceil(b.size.height);
	NSWindow *win = [(NSView *)view window];
	double scale = win ? [win backingScaleFactor] : 2.0;
	if (scale <= 0) scale = 1.0;
	if (s->ctx && w == s->width && h == s->height && scale == s->scale) return s;
	long pw = (long)ceil((w > 0 ? w : 1) * scale), ph = (long)ceil((h > 0 ? h : 1) * scale);
	CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
	CGContextRef ctx = CGBitmapContextCreate(NULL, (size_t)pw, (size_t)ph, 8, 0, cs,
		kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
	CGColorSpaceRelease(cs);
	if (!ctx) return s;
	CGContextSetRGBFillColor(ctx, 0, 0, 0, 1);
	CGContextFillRect(ctx, CGRectMake(0, 0, pw, ph));
	if (s->ctx) {
		CGImageRef old = CGBitmapContextCreateImage(s->ctx);
		if (old) {
			// Old pixels, old scale, pinned to the top left (y is up here).
			double ow = (double)s->pw * scale / s->scale, oh = (double)s->ph * scale / s->scale;
			CGContextDrawImage(ctx, CGRectMake(0, ph - oh, ow, oh), old);
			CGImageRelease(old);
		}
		CGContextRelease(s->ctx);
	}
	// Draw in points with the origin at the top left.
	CGContextTranslateCTM(ctx, 0, ph);
	CGContextScaleCTM(ctx, scale, -scale);
	[s->gctx release];
	s->gctx = [[NSGraphicsContext graphicsContextWithCGContext:ctx flipped:YES] retain];
	s->ctx = ctx;
	s->pw = pw;
	s->ph = ph;
	s->scale = scale;
	s->width = w;
	s->height = h;
	s->resized = 1;
	return s;
}

static CGFloat nomen_canvas_channel(long rgb, int shift) {
	return (CGFloat)((rgb >> shift) & 255) / 255.0;
}

struct Container;
struct Window;
// nomen_layout_thunk is a free function (defined in Nomen below) that
// forwards to Container.layout — exported for C linkage on both
// backends, unlike the layout method itself. It takes the Container by
// `ref` (mutable reference): as a mv struct, `ref Container` lowers
// to `struct Container *` (the address of the value), so the callback
// passes the stored instance address directly. The address must stay
// valid for as long as the delegate is installed — an app-lifetime
// Container binding (or a Box<Container>).

static void *g_resize_grid = 0;
static void *g_resize_win = 0;
void nomen_set_resize_target(void *grid, void *win) {
	g_resize_grid = grid;
	g_resize_win = win;
}
// Close interception (Window.run consults the app's
// close_requested): the delegate REFUSES the native close and sets
// the pending flag; the Nomen loop consumes it next frame — the app
// declines (flag cleared, window stays) or accepts (close() forces
// past this via nomen_close_forced). External linkage: Window's
// close() and close_pending() extern both flags.
int nomen_close_pending = 0;
int nomen_close_forced = 0;
// App-lifetime quit: set by Window.quit() — the keep-alive pump
// (Window.keep_alive) returns when it is set. On macOS the process
// stays alive after the last window closes (the platform
// convention); quitting is explicit.
int nomen_app_quit = 0;
// Set by the Dock-click reopen handler; Window.run resumes the
// frame loop when it is set.
int nomen_app_reopen = 0;
// The app menu's Quit item (⌘Q): sets the same flag Window.quit()
// sets, so main unwinds normally instead of hard-exiting.
void nomen_quit_clicked_imp(id self, SEL cmd, id sender) {
	(void)self; (void)cmd; (void)sender;
	nomen_app_quit = 1;
}
// Dock click while every window is closed: re-show the window and
// tell the Nomen loop to resume its frame loop.
BOOL nomen_app_should_reopen_imp(id self, SEL cmd, id notification, BOOL flag) {
	(void)self; (void)cmd; (void)notification; (void)flag;
	nomen_app_reopen = 1;
	return NO; // handled — the Nomen loop re-shows the window
}
BOOL nomen_window_should_close_imp(id self, SEL cmd, id notification) {
	(void)self; (void)cmd; (void)notification;
	if (nomen_close_forced) return YES;
	nomen_close_pending = 1;
	return NO;
}
// The one NSApp/window delegate class (resize, close interception,
// menu Quit, Dock reopen). Created lazily, registered once.
void nomen_window_did_resize(id self, SEL cmd, id notification);
Class nomen_delegate_class(void) {
	Class Dc = objc_getClass("NomenResizeDelegate");
	if (!Dc) {
		Dc = objc_allocateClassPair(objc_getClass("NSObject"), "NomenResizeDelegate", 0);
		if (Dc) {
			class_addMethod(Dc, sel_registerName("windowDidResize:"), (IMP)nomen_window_did_resize, "v@:@");
			// Close interception: refuse the native close, set the
			// pending flag, let Window.run consult the app.
			class_addMethod(Dc, sel_registerName("windowShouldClose:"), (IMP)nomen_window_should_close_imp, "c@:@");
			class_addMethod(Dc, sel_registerName("quitClicked:"), (IMP)nomen_quit_clicked_imp, "v@:@");
			class_addMethod(Dc, sel_registerName("applicationShouldHandleReopen:hasVisibleWindows:"), (IMP)nomen_app_should_reopen_imp, "c@:@c");
			objc_registerClassPair(Dc);
		}
	}
	return Dc;
}
// The standard app menu: an app submenu with Quit (⌘Q). Quit sets
// the app-quit flag on the delegate so main unwinds normally
// (terminate: would hard-exit past Nomen's cleanup).
void nomen_install_app_menu(id delegate) {
	static BOOL installed = 0;
	if (installed) return;
	installed = 1;
	id nsapp = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
	((void(*)(id, SEL, id))objc_msgSend)(nsapp, sel_registerName("setDelegate:"), delegate);
	id nsstr = (id)objc_getClass("NSString");
	SEL utf8 = sel_registerName("stringWithUTF8String:");
	id menubar = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSMenu"), sel_registerName("alloc"));
	menubar = ((id(*)(id, SEL))objc_msgSend)(menubar, sel_registerName("init"));
	id app_item = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSMenuItem"), sel_registerName("alloc"));
	app_item = ((id(*)(id, SEL, id, SEL, id))objc_msgSend)(app_item, sel_registerName("initWithTitle:action:keyEquivalent:"), ((id(*)(id, SEL, const char*))objc_msgSend)(nsstr, utf8, "Nomen"), (SEL)0, ((id(*)(id, SEL, const char*))objc_msgSend)(nsstr, utf8, ""));
	id submenu = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSMenu"), sel_registerName("alloc"));
	submenu = ((id(*)(id, SEL, id))objc_msgSend)(submenu, sel_registerName("initWithTitle:"), ((id(*)(id, SEL, const char*))objc_msgSend)(nsstr, utf8, "Nomen"));
	id quit_item = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSMenuItem"), sel_registerName("alloc"));
	quit_item = ((id(*)(id, SEL, id, SEL, id))objc_msgSend)(quit_item, sel_registerName("initWithTitle:action:keyEquivalent:"), ((id(*)(id, SEL, const char*))objc_msgSend)(nsstr, utf8, "Quit"), sel_registerName("quitClicked:"), ((id(*)(id, SEL, const char*))objc_msgSend)(nsstr, utf8, "q"));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(quit_item, sel_registerName("setKeyEquivalentModifierMask:"), 1UL << 20);
	((void(*)(id, SEL, id))objc_msgSend)(quit_item, sel_registerName("setTarget:"), delegate);
	((void(*)(id, SEL, id))objc_msgSend)(submenu, sel_registerName("addItem:"), quit_item);
	((void(*)(id, SEL, id))objc_msgSend)(app_item, sel_registerName("setSubmenu:"), submenu);
	((void(*)(id, SEL, id))objc_msgSend)(menubar, sel_registerName("addItem:"), app_item);
	((void(*)(id, SEL, id))objc_msgSend)(nsapp, sel_registerName("setMainMenu:"), menubar);
}
void nomen_window_did_resize(id self, SEL cmd, id notification) {
	(void)self; (void)cmd; (void)notification;
	if (g_resize_grid && g_resize_win) {
		nomen_layout_thunk((struct Container*)g_resize_grid, (struct Window*)g_resize_win);
	}
}

static unsigned long long nomen_scroll_reg_sv[8];
static unsigned long long nomen_scroll_reg_doc[8];
static void *nomen_scroll_reg_grid[8];
static int nomen_scroll_reg_n = 0;
void nomen_scroll_register(unsigned long long sv, unsigned long long doc, void *grid) {
	if (nomen_scroll_reg_n >= 8) return;
	nomen_scroll_reg_sv[nomen_scroll_reg_n] = sv;
	nomen_scroll_reg_doc[nomen_scroll_reg_n] = doc;
	nomen_scroll_reg_grid[nomen_scroll_reg_n] = grid;
	nomen_scroll_reg_n++;
}
// The companion-emitted thunk (a free function, defined at the
// bottom of this file) carries the asm label that maps its symbol
// for the asm side; the label goes on this FIRST declaration too —
// clang rejects an asm label applied after first use.

void nomen_scroll_relayout_all(void *win, long long first) {
	for (int i = 0; i < nomen_scroll_reg_n; i++) {
		nomen_scroll_thunk(
			(nm_Container *)nomen_scroll_reg_grid[i],
			nomen_scroll_reg_sv[i], nomen_scroll_reg_doc[i],
			(nm_Window *)win, first);
	}
}

static void *nomen_pane_reg_grid[8];
static unsigned long long nomen_pane_reg_win[8];
static int nomen_pane_reg_n = 0;
void nomen_pane_register(void *grid, unsigned long long handle) {
	if (nomen_pane_reg_n >= 8) return;
	nomen_pane_reg_grid[nomen_pane_reg_n] = grid;
	nomen_pane_reg_win[nomen_pane_reg_n] = handle;
	nomen_pane_reg_n++;
}
void nomen_pane_relayout_all(void) {
	for (int i = 0; i < nomen_pane_reg_n; i++) {


		nm_Window pane_win;

		pane_win.handle = nomen_pane_reg_win[i];
		nomen_layout_thunk((struct Container *)nomen_pane_reg_grid[i], (struct Window *)&pane_win);
	}
}

static void *nomen_click_target = 0;
static unsigned long long nomen_click_queue[64];
static int nomen_click_count = 0;
static void nomen_click_push(unsigned long long h) {
	if (nomen_click_count >= 64) return;
	nomen_click_queue[nomen_click_count++] = h;
}
static long long nomen_click_take(unsigned long long h) {
	for (int i = 0; i < nomen_click_count; i++) {
		if (nomen_click_queue[i] == h) {
			for (int j = i; j < nomen_click_count - 1; j++) {
				nomen_click_queue[j] = nomen_click_queue[j + 1];
			}
			nomen_click_count--;
			return 1;
		}
	}
	return 0;
}
static void nomen_click_action(id self, SEL cmd, id sender) {
	(void)self; (void)cmd;
	nomen_click_push((unsigned long long)(void *)sender);
}
static void nomen_click_arm(unsigned long long handle) {
	Class Tc = objc_getClass("NomenClickTarget");
	if (!Tc) {
		Tc = objc_allocateClassPair(objc_getClass("NSObject"), "NomenClickTarget", 0);
		if (Tc) {
			class_addMethod(Tc, sel_registerName("clickAction:"), (IMP)nomen_click_action, "v@:@");
			objc_registerClassPair(Tc);
		}
	}
	if (!nomen_click_target && Tc) {
		nomen_click_target = (void *)((id(*)(id, SEL))objc_msgSend)((id)Tc, sel_registerName("new"));
	}
	if (nomen_click_target) {
		id control = (id)handle;
		((void(*)(id, SEL, id))objc_msgSend)(control, sel_registerName("setTarget:"), (id)nomen_click_target);
		((void(*)(id, SEL, SEL))objc_msgSend)(control, sel_registerName("setAction:"), sel_registerName("clickAction:"));
	}
}

static unsigned long long nomen_select_queue[64];
static int nomen_select_count = 0;
void nomen_select_push(unsigned long long h) {
	if (nomen_select_count >= 64) return;
	nomen_select_queue[nomen_select_count++] = h;
}
long long nomen_select_take(unsigned long long h) {
	for (int i = 0; i < nomen_select_count; i++) {
		if (nomen_select_queue[i] == h) {
			for (int j = i; j < nomen_select_count - 1; j++) {
				nomen_select_queue[j] = nomen_select_queue[j + 1];
			}
			nomen_select_count--;
			return 1;
		}
	}
	return 0;
}
static void *nomen_select_target = 0;
static void nomen_select_action(id self, SEL cmd, id sender) {
	(void)self; (void)cmd;
	nomen_select_push((unsigned long long)(void *)sender);
}
static void nomen_select_arm(unsigned long long handle) {
	Class Tc = objc_getClass("NomenSelectTarget");
	if (!Tc) {
		Tc = objc_allocateClassPair(objc_getClass("NSObject"), "NomenSelectTarget", 0);
		if (Tc) {
			class_addMethod(Tc, sel_registerName("selectAction:"), (IMP)nomen_select_action, "v@:@");
			objc_registerClassPair(Tc);
		}
	}
	if (!nomen_select_target && Tc) {
		nomen_select_target = (void *)((id(*)(id, SEL))objc_msgSend)((id)Tc, sel_registerName("new"));
	}
	if (nomen_select_target) {
		id control = (id)handle;
		((void(*)(id, SEL, id))objc_msgSend)(control, sel_registerName("setTarget:"), (id)nomen_select_target);
		((void(*)(id, SEL, SEL))objc_msgSend)(control, sel_registerName("setAction:"), sel_registerName("selectAction:"));
	}
}

static unsigned long long nomen_submit_queue[64];
static int nomen_submit_count = 0;
void nomen_submit_push(unsigned long long h) {
	if (nomen_submit_count >= 64) return;
	nomen_submit_queue[nomen_submit_count++] = h;
}
long long nomen_submit_take(unsigned long long h) {
	for (int i = 0; i < nomen_submit_count; i++) {
		if (nomen_submit_queue[i] == h) {
			for (int j = i; j < nomen_submit_count - 1; j++) {
				nomen_submit_queue[j] = nomen_submit_queue[j + 1];
			}
			nomen_submit_count--;
			return 1;
		}
	}
	return 0;
}
static void *nomen_submit_target = 0;
static void nomen_submit_action(id self, SEL cmd, id sender) {
	(void)self; (void)cmd;
	nomen_submit_push((unsigned long long)(void *)sender);
}
static void nomen_submit_arm(unsigned long long handle) {
	Class Tc = objc_getClass("NomenSubmitTarget");
	if (!Tc) {
		Tc = objc_allocateClassPair(objc_getClass("NSObject"), "NomenSubmitTarget", 0);
		if (Tc) {
			class_addMethod(Tc, sel_registerName("submitAction:"), (IMP)nomen_submit_action, "v@:@");
			objc_registerClassPair(Tc);
		}
	}
	if (!nomen_submit_target && Tc) {
		nomen_submit_target = (void *)((id(*)(id, SEL))objc_msgSend)((id)Tc, sel_registerName("new"));
	}
	if (nomen_submit_target) {
		id control = (id)handle;
		((void(*)(id, SEL, id))objc_msgSend)(control, sel_registerName("setTarget:"), (id)nomen_submit_target);
		((void(*)(id, SEL, SEL))objc_msgSend)(control, sel_registerName("setAction:"), sel_registerName("submitAction:"));
	}
}

static char **g_list_rows = 0;
static long long g_list_count = 0;
static long long g_list_cap = 0;
static id g_list_delegate = 0;

// Append a NUL-terminated copy of `text`; returns the new count.
static long long nomen_list_append(const char *text) {
	if (g_list_count == g_list_cap) {
		long long cap = g_list_cap ? g_list_cap * 2 : 16;
		char **rows = (char **)(realloc)(g_list_rows, (size_t)(cap * sizeof(char *)));
		if (!rows) return g_list_count;
		g_list_rows = rows;
		g_list_cap = cap;
	}
	g_list_rows[g_list_count] = (strdup)(text);
	g_list_count += 1;
	return g_list_count;
}

// Free row `index`, shifting the tail left.
static void nomen_list_remove_at(long long index) {
	if (index < 0 || index >= g_list_count) return;
	(free)(g_list_rows[index]);
	for (long long i = index; i + 1 < g_list_count; i++) {
		g_list_rows[i] = g_list_rows[i + 1];
	}
	g_list_count -= 1;
}

static void nomen_list_clear_rows(void) {
	for (long long i = 0; i < g_list_count; i++) (free)(g_list_rows[i]);
	g_list_count = 0;
}

static long long nomen_list_number_of_rows(id self, SEL cmd, id tv) {
	(void)self; (void)cmd; (void)tv;
	return g_list_count;
}

static id nomen_list_object_value(id self, SEL cmd, id tv, id col, long long row) {
	(void)self; (void)cmd; (void)tv; (void)col;
	const char *text = (row < 0 || row >= g_list_count) ? "" : g_list_rows[row];
	return ((id(*)(id, SEL, const char*))objc_msgSend)(
		(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text);
}

// The delegate's selection hook (see the c twin above).
static void nomen_list_selection_did_change(id self, SEL cmd, id note) {
	(void)self; (void)cmd;
	id tv = ((id(*)(id, SEL))objc_msgSend)(note, sel_registerName("object"));
	extern void nomen_select_push(unsigned long long);
	nomen_select_push((unsigned long long)(void *)tv);
}

static id nomen_list_delegate_class(void) {
	Class Dl = objc_getClass("NomenListDelegate");
	if (!Dl) {
		Dl = objc_allocateClassPair(objc_getClass("NSObject"), "NomenListDelegate", 0);
		if (Dl) {
			class_addMethod(Dl, sel_registerName("numberOfRowsInTableView:"),
				(IMP)nomen_list_number_of_rows, "l@:@");
			class_addMethod(Dl, sel_registerName("tableView:objectValueForTableColumn:row:"),
				(IMP)nomen_list_object_value, "@@:@@@l");
			class_addMethod(Dl, sel_registerName("tableViewSelectionDidChange:"),
				(IMP)nomen_list_selection_did_change, "v@:@");
			objc_registerClassPair(Dl);
		}
	}
	return Dl;
}

static long long g_menu_last_tag = -1;
static id g_menu_target = 0;

static void nomen_menu_item_action(id self, SEL cmd, id sender) {
	(void)self; (void)cmd;
	g_menu_last_tag = ((long long(*)(id, SEL))objc_msgSend)(sender, sel_registerName("tag"));
}

static id nomen_menu_target(void) {
	Class Mt = objc_getClass("NomenMenuTarget");
	if (!Mt) {
		Mt = objc_allocateClassPair(objc_getClass("NSObject"), "NomenMenuTarget", 0);
		if (Mt) {
			class_addMethod(Mt, sel_registerName("nomenMenuItemAction:"),
				(IMP)nomen_menu_item_action, "v@:@");
			objc_registerClassPair(Mt);
		}
	}
	if (!g_menu_target) {
		g_menu_target = ((id(*)(id, SEL))objc_msgSend)(Mt, sel_registerName("new"));
	}
	return g_menu_target;
}

// Edge-triggered read: the poll consumes the tag (resets to -1).
long long nomen_menu_last_tag(void) {
	long long tag = g_menu_last_tag;
	g_menu_last_tag = -1;
	return tag;
}

// The on_item_select drain's consume-and-stash (see the c twin
// above).
long long g_menu_selected_tag = -1;
unsigned char nomen_menu_take_select(void) {
	long long tag = nomen_menu_last_tag();
	if (tag < 0) return 0;
	g_menu_selected_tag = tag;
	return 1;
}
long long nomen_menu_selected_tag(void) {
	return g_menu_selected_tag;
}

#define NOMEN_TREE_MAX 256
static char *g_tree_text[NOMEN_TREE_MAX];
static long long g_tree_parent[NOMEN_TREE_MAX]; // -1 = top level
static long long g_tree_count = 0;
static id g_tree_delegate = 0;

// Append a NUL-terminated copy of `text` under `parent` (-1 = top
// level); returns the new node's index or -1 when the pool is full.
static long long nomen_tree_append(const char *text, long long parent) {
	if (g_tree_count >= NOMEN_TREE_MAX) return -1;
	if (parent < -1 || parent >= g_tree_count) return -1;
	g_tree_text[g_tree_count] = (strdup)(text);
	g_tree_parent[g_tree_count] = parent;
	g_tree_count += 1;
	return g_tree_count - 1;
}

// The index of the `n`-th child of `parent` (-1 = top level), or -1.
static long long nomen_tree_child(long long parent, long long n) {
	long long seen = 0;
	for (long long i = 0; i < g_tree_count; i++) {
		if (g_tree_parent[i] == parent) {
			if (seen == n) return i;
			seen += 1;
		}
	}
	return -1;
}

static long long nomen_tree_children_of(long long parent) {
	long long n = 0;
	for (long long i = 0; i < g_tree_count; i++) {
		if (g_tree_parent[i] == parent) n += 1;
	}
	return n;
}

// NSOutlineView items are opaque objects AppKit may retain, hash, or
// message — so the node handle is a REAL NSNumber (autoreleased, like
// every NSString this library hands AppKit); a bare integer pointer
// would crash on retain.
static id nomen_tree_item(long long index) {
	return ((id(*)(id, SEL, long long))objc_msgSend)(
		(id)objc_getClass("NSNumber"), sel_registerName("numberWithLong:"), index);
}

static long long nomen_tree_index(id item) {
	return ((long long(*)(id, SEL))objc_msgSend)(item, sel_registerName("longValue"));
}

static long long nomen_tree_number_of_children(id self, SEL cmd, id tv, id item) {
	(void)self; (void)cmd; (void)tv;
	long long parent = item ? nomen_tree_index(item) : -1;
	if (parent >= g_tree_count) return 0;
	return nomen_tree_children_of(parent);
}

static BOOL nomen_tree_is_expandable(id self, SEL cmd, id tv, id item) {
	(void)self; (void)cmd; (void)tv;
	long long parent = item ? nomen_tree_index(item) : -1;
	if (parent >= g_tree_count) return 0;
	return nomen_tree_children_of(parent) > 0 ? 1 : 0;
}

static id nomen_tree_child_of_item(id self, SEL cmd, id tv, long long index, id item) {
	(void)self; (void)cmd; (void)tv;
	long long parent = item ? nomen_tree_index(item) : -1;
	if (parent >= g_tree_count) return (id)0;
	long long child = nomen_tree_child(parent, index);
	return child < 0 ? (id)0 : nomen_tree_item(child);
}

static id nomen_tree_object_value(id self, SEL cmd, id tv, id col, id item) {
	(void)self; (void)cmd; (void)tv; (void)col;
	long long idx = item ? nomen_tree_index(item) : -1;
	const char *text = (idx < 0 || idx >= g_tree_count) ? "" : g_tree_text[idx];
	return ((id(*)(id, SEL, const char*))objc_msgSend)(
		(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text);
}

// The delegate's selection hook (see the c twin above).
static void nomen_tree_selection_did_change(id self, SEL cmd, id note) {
	(void)self; (void)cmd;
	id ov = ((id(*)(id, SEL))objc_msgSend)(note, sel_registerName("object"));
	extern void nomen_select_push(unsigned long long);
	nomen_select_push((unsigned long long)(void *)ov);
}

static id nomen_tree_delegate_class(void) {
	Class Od = objc_getClass("NomenOutlineDelegate");
	if (!Od) {
		Od = objc_allocateClassPair(objc_getClass("NSObject"), "NomenOutlineDelegate", 0);
		if (Od) {
			class_addMethod(Od, sel_registerName("outlineView:numberOfChildrenOfItem:"),
				(IMP)nomen_tree_number_of_children, "l@:@@");
			class_addMethod(Od, sel_registerName("outlineView:isItemExpandable:"),
				(IMP)nomen_tree_is_expandable, "c@:@@");
			class_addMethod(Od, sel_registerName("outlineView:child:ofItem:"),
				(IMP)nomen_tree_child_of_item, "@@:@l@");
			class_addMethod(Od, sel_registerName("outlineView:objectValueForTableColumn:byItem:"),
				(IMP)nomen_tree_object_value, "@@:@@@");
			class_addMethod(Od, sel_registerName("tableViewSelectionDidChange:"),
				(IMP)nomen_tree_selection_did_change, "v@:@");
			objc_registerClassPair(Od);
		}
	}
	if (!g_tree_delegate) {
		g_tree_delegate = ((id(*)(id, SEL))objc_msgSend)(Od, sel_registerName("new"));
	}
	return g_tree_delegate;
}

static id nomen_doc_content_view(id self, SEL cmd) {
	(void)cmd;
	return self;
}
static id nomen_document_view_class(void) {
	Class Dv = objc_getClass("NomenDocumentView");
	if (!Dv) {
		Dv = objc_allocateClassPair(objc_getClass("NSView"), "NomenDocumentView", 0);
		if (Dv) {
			class_addMethod(Dv, sel_registerName("contentView"), (IMP)nomen_doc_content_view, "@@:");
			objc_registerClassPair(Dv);
		}
	}
	return Dv;
}

static id nomen_pane_content_view(id self, SEL cmd) {
	(void)cmd;
	return self;
}
static id nomen_pane_class(void) {
	Class Pv = objc_getClass("NomenSplitPaneView");
	if (!Pv) {
		Pv = objc_allocateClassPair(objc_getClass("NSView"), "NomenSplitPaneView", 0);
		if (Pv) {
			class_addMethod(Pv, sel_registerName("contentView"), (IMP)nomen_pane_content_view, "@@:");
			objc_registerClassPair(Pv);
		}
	}
	return Pv;
}

// The delegate's resize-subviews hook (see the c twin above — note
// the axis: isVertical YES means panes advance along X).
static void nomen_split_resize_panes(id self, SEL cmd, id sv, NSSize oldSize) {
	(void)self; (void)cmd; (void)oldSize;
	id subviews = ((id(*)(id, SEL))objc_msgSend)(sv, sel_registerName("subviews"));
	long long n = ((long long(*)(id, SEL))objc_msgSend)(subviews, sel_registerName("count"));
	if (n < 1) return;
	CGRect bounds = ((CGRect(*)(id, SEL))objc_msgSend)(sv, sel_registerName("bounds"));
	BOOL vertical = ((BOOL(*)(id, SEL))objc_msgSend)(sv, sel_registerName("isVertical"));
	double thickness = ((double(*)(id, SEL))objc_msgSend)(sv, sel_registerName("dividerThickness"));
	// Panes advance along `extent` and every pane spans `cross`.
	double extent = vertical ? bounds.size.width : bounds.size.height;
	double cross = vertical ? bounds.size.height : bounds.size.width;
	double cursor = 0;
	for (long long i = 0; i < n; i++) {
		id pane = ((id(*)(id, SEL, unsigned long long))objc_msgSend)(
			subviews, sel_registerName("objectAtIndex:"), (unsigned long long)i);
		CGRect f = ((CGRect(*)(id, SEL))objc_msgSend)(pane, sel_registerName("frame"));
		double size;
		if (i < n - 1) {
			size = vertical ? f.size.width : f.size.height;
			// Clamp: later panes keep at least their dividers' room,
			// so the kept sizes can never overflow the bounds.
			double room = extent - cursor - (n - 1 - i) * thickness;
			if (size > room) size = room;
		} else {
			size = extent - cursor;
		}
		if (size < 0) size = 0;
		CGRect nf = vertical
			? CGRectMake(cursor, 0, size, cross)
			: CGRectMake(0, cursor, cross, size);
		((void(*)(id, SEL, CGRect))objc_msgSend)(pane, sel_registerName("setFrame:"), nf);
		cursor += size + thickness;
	}
}
static id g_split_delegate = 0;
static id nomen_split_delegate(void) {
	Class Sd = objc_getClass("NomenSplitDelegate");
	if (!Sd) {
		Sd = objc_allocateClassPair(objc_getClass("NSObject"), "NomenSplitDelegate", 0);
		if (Sd) {
			class_addMethod(Sd, sel_registerName("splitView:resizeSubviewsWithOldSize:"),
				(IMP)nomen_split_resize_panes, "v@:@@{NSSize=dd}");
			objc_registerClassPair(Sd);
		}
	}
	if (!g_split_delegate) {
		g_split_delegate = ((id(*)(id, SEL))objc_msgSend)(Sd, sel_registerName("new"));
	}
	return g_split_delegate;
}

#define NOMEN_TABLE_MAX_ROWS 256
#define NOMEN_TABLE_MAX_COLS 8
static char *g_table_cells[NOMEN_TABLE_MAX_ROWS * NOMEN_TABLE_MAX_COLS];
static long long g_table_cols = 0;
static long long g_table_rows = 0;
static id g_table_delegate = 0;

// Append an empty row (cells render as "" until set_cell); returns
// the new row index or -1 when the pool is full.
static long long nomen_table_append_row(void) {
	if (g_table_rows >= NOMEN_TABLE_MAX_ROWS) return -1;
	for (long long c = 0; c < g_table_cols; c++) {
		g_table_cells[g_table_rows * g_table_cols + c] = 0;
	}
	g_table_rows += 1;
	return g_table_rows - 1;
}

static void nomen_table_set_cell(long long row, long long col, const char *text) {
	if (row < 0 || row >= g_table_rows) return;
	if (col < 0 || col >= g_table_cols) return;
	long long i = row * g_table_cols + col;
	(free)(g_table_cells[i]);
	g_table_cells[i] = (strdup)(text);
}

static void nomen_table_remove_row(long long row) {
	if (row < 0 || row >= g_table_rows) return;
	for (long long c = 0; c < g_table_cols; c++) {
		(free)(g_table_cells[row * g_table_cols + c]);
	}
	// Shift the tail rows left (cols pointers per row).
	for (long long r = row; r + 1 < g_table_rows; r++) {
		for (long long c = 0; c < g_table_cols; c++) {
			g_table_cells[r * g_table_cols + c] =
				g_table_cells[(r + 1) * g_table_cols + c];
		}
	}
	g_table_rows -= 1;
}

static void nomen_table_clear(void) {
	for (long long i = 0; i < g_table_rows * g_table_cols; i++) {
		(free)(g_table_cells[i]);
		g_table_cells[i] = 0;
	}
	g_table_rows = 0;
}

static long long nomen_table_number_of_rows(id self, SEL cmd, id tv) {
	(void)self; (void)cmd; (void)tv;
	return g_table_rows;
}

// The view-based cell: an NSTableCellView identified by its COLUMN,
// recycled through makeViewWithIdentifier as rows scroll (the reuse
// ListView's cell-based rows didn't have).
static id nomen_table_view_for_cell(id self, SEL cmd, id tv, id col, long long row) {
	(void)self; (void)cmd; (void)tv;
	// The cell identifier is the COLUMN'S IDENTIFIER STRING (AppKit
	// parses the identifier into an internal UIID — passing the
	// NSTableColumn object itself traps in _NSInternalUIIDParse the
	// first time a cell is actually built).
	id col_id = ((id(*)(id, SEL))objc_msgSend)(col, sel_registerName("identifier"));
	id cell = ((id(*)(id, SEL, id, id))objc_msgSend)(
		tv, sel_registerName("makeViewWithIdentifier:owner:"), col_id, g_table_delegate);
	if (!cell) {
		cell = ((id(*)(id, SEL, CGRect))objc_msgSend)(
			((id(*)(id, SEL))objc_msgSend)(
				(id)objc_getClass("NSTableCellView"), sel_registerName("alloc")),
			sel_registerName("initWithFrame:"),
			((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 100, 22));
		((void(*)(id, SEL, id))objc_msgSend)(cell, sel_registerName("setIdentifier:"), col_id);
		id tf = ((id(*)(id, SEL, CGRect))objc_msgSend)(
			((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTextField"), sel_registerName("alloc")),
			sel_registerName("initWithFrame:"),
			((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 100, 22));
		((void(*)(id, SEL, BOOL))objc_msgSend)(tf, sel_registerName("setBezeled:"), 0);
		((void(*)(id, SEL, BOOL))objc_msgSend)(tf, sel_registerName("setDrawsBackground:"), 0);
		((void(*)(id, SEL, BOOL))objc_msgSend)(tf, sel_registerName("setEditable:"), 0);
		((void(*)(id, SEL, BOOL))objc_msgSend)(tf, sel_registerName("setSelectable:"), 0);
		((void(*)(id, SEL, long long))objc_msgSend)(tf, sel_registerName("setLineBreakMode:"), 4);
		((void(*)(id, SEL, unsigned long long))objc_msgSend)(tf, sel_registerName("setAutoresizingMask:"), 2UL);
		((void(*)(id, SEL, id))objc_msgSend)(cell, sel_registerName("setTextField:"), tf);
		((void(*)(id, SEL, id))objc_msgSend)(cell, sel_registerName("addSubview:"), tf);
		((void(*)(id, SEL))objc_msgSend)(tf, sel_registerName("release"));
	}
	long long c = ((long long(*)(id, SEL, id))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)(tv, sel_registerName("tableColumns")),
		sel_registerName("indexOfObject:"), col);
	const char *text = "";
	if (row >= 0 && row < g_table_rows && c >= 0 && c < g_table_cols) {
		const char *cell_text = g_table_cells[row * g_table_cols + c];
		if (cell_text) text = cell_text;
	}
	id tf = ((id(*)(id, SEL))objc_msgSend)(cell, sel_registerName("textField"));
	if (tf) {
		((void(*)(id, SEL, id))objc_msgSend)(
			tf, sel_registerName("setStringValue:"),
			((id(*)(id, SEL, const char*))objc_msgSend)(
				(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text));
	}
	return cell;
}

// The delegate's selection hook: every selection change — user click
// AND programmatic select_row — pushes the table view's handle into
// the shared selection record (the on_select feed; the ring lives
// in Control.nm next to the click ring).
static void nomen_table_selection_did_change(id self, SEL cmd, id note) {
	(void)self; (void)cmd;
	id tv = ((id(*)(id, SEL))objc_msgSend)(note, sel_registerName("object"));
	extern void nomen_select_push(unsigned long long);
	nomen_select_push((unsigned long long)(void *)tv);
}

static id nomen_table_delegate_class(void) {
	Class Td = objc_getClass("NomenTableBridge");
	if (!Td) {
		Td = objc_allocateClassPair(objc_getClass("NSObject"), "NomenTableBridge", 0);
		if (Td) {
			class_addMethod(Td, sel_registerName("numberOfRowsInTableView:"),
				(IMP)nomen_table_number_of_rows, "l@:@");
			class_addMethod(Td, sel_registerName("tableView:viewForTableColumn:row:"),
				(IMP)nomen_table_view_for_cell, "@@:@@@l");
			class_addMethod(Td, sel_registerName("tableViewSelectionDidChange:"),
				(IMP)nomen_table_selection_did_change, "v@:@");
			objc_registerClassPair(Td);
		}
	}
	if (!g_table_delegate) {
		g_table_delegate = ((id(*)(id, SEL))objc_msgSend)(Td, sel_registerName("new"));
	}
	return g_table_delegate;
}

static id nomen_tab_content_view(id self, SEL cmd) {
	(void)cmd;
	return self;
}
static id nomen_tab_page_class(void) {
	Class Pv = objc_getClass("NomenTabPageView");
	if (!Pv) {
		Pv = objc_allocateClassPair(objc_getClass("NSView"), "NomenTabPageView", 0);
		if (Pv) {
			class_addMethod(Pv, sel_registerName("contentView"), (IMP)nomen_tab_content_view, "@@:");
			objc_registerClassPair(Pv);
		}
	}
	return Pv;
}

// The shared tab-view delegate (see the c twin above).
static void nomen_tab_did_select(id self, SEL cmd, id tv, id item) {
	(void)self; (void)cmd; (void)item;
	extern void nomen_select_push(unsigned long long);
	nomen_select_push((unsigned long long)(void *)tv);
}
static id g_tab_delegate = 0;
static id nomen_tab_delegate(void) {
	Class Td = objc_getClass("NomenTabsDelegate");
	if (!Td) {
		Td = objc_allocateClassPair(objc_getClass("NSObject"), "NomenTabsDelegate", 0);
		if (Td) {
			class_addMethod(Td, sel_registerName("tabView:didSelectTabViewItem:"),
				(IMP)nomen_tab_did_select, "v@:@@");
			objc_registerClassPair(Td);
		}
	}
	if (!g_tab_delegate) {
		g_tab_delegate = ((id(*)(id, SEL))objc_msgSend)(Td, sel_registerName("new"));
	}
	return g_tab_delegate;
}

static long long g_toolbar_last_tag = -1;
static long long g_toolbar_count = 0;
static id g_toolbar_delegate = 0;
// Per-item custom labels ("": fall back to "Item <index>"). Indexed
// by item tag; the delegate's item builder reads it lazily.
static char g_toolbar_labels[32][64];

static void nomen_toolbar_action(id self, SEL cmd, id sender) {
	(void)self; (void)cmd;
	g_toolbar_last_tag = ((long long(*)(id, SEL))objc_msgSend)(sender, sel_registerName("tag"));
}

// The identifier list is "0"…"count-1" — the index doubles as the tag.
static id nomen_toolbar_identifiers(void) {
	id array = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSMutableArray"), sel_registerName("array"));
	for (long long i = 0; i < g_toolbar_count; i++) {
		char buf[16];
		snprintf(buf, sizeof(buf), "%lld", i);
		((void(*)(id, SEL, id))objc_msgSend)(array, sel_registerName("addObject:"),
			((id(*)(id, SEL, const char*))objc_msgSend)(
				(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), buf));
	}
	return array;
}

static id nomen_toolbar_item(id self, SEL cmd, id tv, id ident, long long insert) {
	(void)self; (void)cmd; (void)tv; (void)insert;
	long long idx = ((long long(*)(id, SEL))objc_msgSend)(ident, sel_registerName("intValue"));
	id item = ((id(*)(id, SEL, id))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSToolbarItem"), sel_registerName("alloc")),
		sel_registerName("initWithItemIdentifier:"), ident);
	char fallback[32];
	snprintf(fallback, sizeof(fallback), "Item %lld", idx);
	const char *text =
		(idx >= 0 && idx < 32 && g_toolbar_labels[idx][0]) ? g_toolbar_labels[idx] : fallback;
	id title = ((id(*)(id, SEL, const char*))objc_msgSend)(
		(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text);
	((void(*)(id, SEL, id))objc_msgSend)(item, sel_registerName("setLabel:"), title);
	((void(*)(id, SEL, long long))objc_msgSend)(item, sel_registerName("setTag:"), idx);
	id btn = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSButton"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 64, 28));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(btn, sel_registerName("setButtonType:"), 1);
	((void(*)(id, SEL, id))objc_msgSend)(btn, sel_registerName("setTitle:"), title);
	((void(*)(id, SEL, SEL))objc_msgSend)(
		btn, sel_registerName("setAction:"), sel_registerName("nomenToolbarAction:"));
	((void(*)(id, SEL, id))objc_msgSend)(btn, sel_registerName("setTarget:"), g_toolbar_delegate);
	((void(*)(id, SEL, id))objc_msgSend)(item, sel_registerName("setView:"), btn);
	((void(*)(id, SEL))objc_msgSend)(btn, sel_registerName("release"));
	return item;
}

// Store an item's custom label and apply it to the live item (items
// are built lazily by the delegate, so the table the builder reads is
// the source of truth).
void nomen_toolbar_set_label(id toolbar, int idx, const char *text) {
	if (idx < 0 || idx >= 32) return;
	snprintf(g_toolbar_labels[idx], sizeof(g_toolbar_labels[idx]), "%s", text);
	if (!toolbar) return;
	id items = ((id(*)(id, SEL))objc_msgSend)(toolbar, sel_registerName("items"));
	long long n = ((long long(*)(id, SEL))objc_msgSend)(items, sel_registerName("count"));
	for (long long i = 0; i < n; i++) {
		id item = ((id(*)(id, SEL, long long))objc_msgSend)(items, sel_registerName("objectAtIndex:"), i);
		if (((long long(*)(id, SEL))objc_msgSend)(item, sel_registerName("tag")) != idx) continue;
		id title = ((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text);
		((void(*)(id, SEL, id))objc_msgSend)(item, sel_registerName("setLabel:"), title);
		id view = ((id(*)(id, SEL))objc_msgSend)(item, sel_registerName("view"));
		if (view) {
			((void(*)(id, SEL, id))objc_msgSend)(view, sel_registerName("setTitle:"), title);
		}
	}
}

static id nomen_toolbar_delegate_class(void) {
	Class Td = objc_getClass("NomenToolbarDelegate");
	if (!Td) {
		Td = objc_allocateClassPair(objc_getClass("NSObject"), "NomenToolbarDelegate", 0);
		if (Td) {
			class_addMethod(Td, sel_registerName("toolbarAllowedItemIdentifiers:"),
				(IMP)nomen_toolbar_identifiers, "@@:@");
			class_addMethod(Td, sel_registerName("toolbarDefaultItemIdentifiers:"),
				(IMP)nomen_toolbar_identifiers, "@@:@");
			class_addMethod(Td, sel_registerName("toolbar:itemForItemIdentifier:willBeInsertedIntoToolbar:"),
				(IMP)nomen_toolbar_item, "@@:@@@c");
			objc_registerClassPair(Td);
		}
	}
	if (!g_toolbar_delegate) {
		g_toolbar_delegate = ((id(*)(id, SEL))objc_msgSend)(Td, sel_registerName("new"));
	}
	return g_toolbar_delegate;
}

// Edge-triggered read: the poll consumes the tag (resets to -1).
long long nomen_toolbar_last_tag(void) {
	long long tag = g_toolbar_last_tag;
	g_toolbar_last_tag = -1;
	return tag;
}

// The on_item_select drain's consume-and-stash (see the c twin
// above).
long long g_toolbar_selected_tag = -1;
unsigned char nomen_toolbar_take_select(void) {
	long long tag = nomen_toolbar_last_tag();
	if (tag < 0) return 0;
	g_toolbar_selected_tag = tag;
	return 1;
}
long long nomen_toolbar_selected_tag(void) {
	return g_toolbar_selected_tag;
}

// The most recent mouse-down (NSLeftMouseDown = 1 or NSRightMouseDown = 3)
// among the events the latest process_events call pumped, in the event
// window's content coordinates (top-left origin). Written by the pump;
// read by click_x/click_y. click_x/click_y deliberately do NOT read the
// live currentEvent: any event after the click in the same batch (a
// mouse-move, drag, or key) would make the coordinates stale or missing,
// so hit-tests would intermittently miss.
static int nomen_last_click_x = -1;
static int nomen_last_click_y = -1;
// The same record's button kind (0 none / 1 left / 2 right), stamped
// by every pump — a quiet pump stamps 0, so the edge expires with
// the frame. External linkage (NOT static, unlike the coordinates):
// Container's take_right_click drain externs it from another TU —
// the focus snapshot's sharing pattern (nomen_window_focus_poll).
int nomen_last_click_kind = 0;
// The full mouse-down record for THIS pump (the exhaustive input
// surface — every button, not just left/right): 1-based button
// number (0 = no mouse-down this frame), AppKit clickCount, and the
// device-independent modifier flags (Command = 0x100000, Option =
// 0x80000, Control = 0x40000, Shift = 0x20000). Zeroed by every
// pump, so the edge expires with the frame. External linkage:
// Container.take_mouse_down externs the button from another TU.
int nomen_last_click_button = 0;
int nomen_last_click_count = 0;
int nomen_last_click_modifiers = 0;
// Scroll-wheel deltas accumulated across this pump's events
// (trackpads emit many small events per frame; momentum counts).
// Zeroed by every pump. External linkage: Scrollable.take_scroll
// externs them from another TU.
double nomen_scroll_dx_acc = 0.0;
double nomen_scroll_dy_acc = 0.0;
// The keyboard record for THIS pump: the hardware keycode of the
// last key-down (NSEventTypeKeyDown = 10) and key-up (type 11),
// -1 = none this frame; the modifiers at key-down; and whether the
// key-down was an auto-repeat (a held key). Zeroed by every pump.
// External linkage: Container.take_key_down / take_key_up extern
// them from another TU. Text entry does NOT flow here (the field
// editor feeds TextBox.on_input) — this record is for shortcuts and
// raw key handling.
int nomen_last_key_code = -1;
int nomen_last_key_modifiers = 0;
int nomen_last_key_repeat = 0;
int nomen_last_key_up_code = -1;
// The pointer-MOVE record for THIS pump (NSEventTypeMouseMoved = 5,
// plus the dragged variants 6/7/26 while a button is held): the last
// seen position, -1 = no move this frame. Zeroed by every pump.
// External linkage: Container.take_mouse_move externs it. Requires
// setAcceptsMouseMovedEvents (armed by every pump below) — without
// it AppKit delivers no move events at all.
int nomen_last_mouse_move_x = -1;
int nomen_last_mouse_move_y = -1;
// Frame time: the pump's wall-clock interval, persisted across
// pumps (NOT zeroed — the first frame reports 0). Read by win.dt().
double nomen_last_pump_time = 0.0;
double nomen_last_dt_ms = 0.0;
// The window-resize record for THIS frame, stamped by Window.run's
// resize detection (not by the pump). External linkage:
// Container.take_resize externs the edge from another TU; the size
// getters (resize_width/resize_height) are Window methods reading
// these directly.
int nomen_last_resized = 0;
int nomen_last_resize_w = 0;
int nomen_last_resize_h = 0;
// The waiting pump (Window.wait_for_events): 1 when each pump first waits
// for an event, and the most it waits in milliseconds (-1: no limit).
int nomen_wait_mode = 0;
long nomen_wait_ms = -1;
// The last key-down's text this pump, with and without the modifiers
// applied (NULL: no key-down). Zeroed by every pump; read by
// Window.key_text / key_base_text.
char *nomen_last_key_text = NULL;
char *nomen_last_key_base = NULL;
// End a waiting pump's wait: an application-defined event wakes
// nextEventMatchingMask (postEvent is safe from any thread).
static void nomen_post_wake(void) {
	@autoreleasepool {
		NSEvent *e = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
			location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0
			context:nil subtype:0x4E4D data1:0 data2:0];
		[[NSApplication sharedApplication] postEvent:e atStart:NO];
	}
}
// Watched file descriptors (Window.watch_fd): a run-loop source each, whose
// read callback wakes the pump. Callbacks are one-shot, so every waiting
// pump re-arms them (data still unread fires again at once).
static struct {
	int fd;
	CFFileDescriptorRef ref;
	CFRunLoopSourceRef src;
} nomen_fd_watches[64];
static int nomen_fd_watch_count = 0;
static void nomen_fd_ready(CFFileDescriptorRef f, CFOptionFlags flags, void *info) {
	(void)f; (void)flags; (void)info;
	nomen_post_wake();
}
static void nomen_fd_watch(int fd) {
	for (int i = 0; i < nomen_fd_watch_count; i++) {
		if (nomen_fd_watches[i].fd == fd) return;
	}
	if (fd < 0 || nomen_fd_watch_count == 64) return;
	CFFileDescriptorRef f = CFFileDescriptorCreate(NULL, fd, false, nomen_fd_ready, NULL);
	if (!f) return;
	CFRunLoopSourceRef src = CFFileDescriptorCreateRunLoopSource(NULL, f, 0);
	CFRunLoopAddSource(CFRunLoopGetMain(), src, kCFRunLoopCommonModes);
	CFFileDescriptorEnableCallBacks(f, kCFFileDescriptorReadCallBack);
	nomen_fd_watches[nomen_fd_watch_count].fd = fd;
	nomen_fd_watches[nomen_fd_watch_count].ref = f;
	nomen_fd_watches[nomen_fd_watch_count].src = src;
	nomen_fd_watch_count++;
}
static void nomen_fd_unwatch(int fd) {
	for (int i = 0; i < nomen_fd_watch_count; i++) {
		if (nomen_fd_watches[i].fd != fd) continue;
		CFRunLoopRemoveSource(CFRunLoopGetMain(), nomen_fd_watches[i].src, kCFRunLoopCommonModes);
		CFRelease(nomen_fd_watches[i].src);
		CFFileDescriptorInvalidate(nomen_fd_watches[i].ref);
		CFRelease(nomen_fd_watches[i].ref);
		nomen_fd_watches[i] = nomen_fd_watches[--nomen_fd_watch_count];
		return;
	}
}
static void nomen_fd_rearm(void) {
	for (int i = 0; i < nomen_fd_watch_count; i++) {
		CFFileDescriptorEnableCallBacks(nomen_fd_watches[i].ref, kCFFileDescriptorReadCallBack);
	}
}

static void *nomen_run_root_grid = 0;
static void *nomen_run_root_win = 0;

unsigned long long nomen_focus_prev = 0;
unsigned long long nomen_focus_cur = 0;
void *nomen_focus_window = 0;
static id nomen_focus_responder(void *win) {
	id fr = ((id(*)(id, SEL))objc_msgSend)((id)win, sel_registerName("firstResponder"));
	if (((BOOL(*)(id, SEL, id))objc_msgSend)(fr, sel_registerName("isKindOfClass:"), (id)objc_getClass("NSTextView"))) {
		id d = ((id(*)(id, SEL))objc_msgSend)(fr, sel_registerName("delegate"));
		if (d) fr = d;
	}
	return fr;
}

extern unsigned long long nomen_focus_prev;
extern unsigned long long nomen_focus_cur;
extern void *nomen_focus_window;
static id nomen_focus_responder(void *win);

extern unsigned long long nomen_focus_prev;
extern unsigned long long nomen_focus_cur;
extern void *nomen_focus_window;
static id nomen_focus_responder(void *win);

struct nomen_input_seen {
	void *handle;
	char *last;
};
static struct nomen_input_seen nomen_input_seen[32];
static int nomen_input_seen_count = 0;

// The armed set: handles this process already armed (a desugar dispatch
// arm re-calls per frame; re-arming would stack recognizers).
static unsigned long long nomen_armed_handles[128];
static int nomen_armed_count = 0;
// Forward declaration: the ring lives in Control.nm's file-scope
// block, whose carrier may hoist AFTER this one (build order, not
// source order).
static void nomen_click_push(unsigned long long h);
static void nomen_view_click_gesture(id self, SEL cmd, id gesture) {
	(void)self; (void)cmd;
	id view = ((id(*)(id, SEL))objc_msgSend)(gesture, sel_registerName("view"));
	nomen_click_push((unsigned long long)(void *)view);
}
static void nomen_window_click_arm(unsigned long long handle) {
	for (int i = 0; i < nomen_armed_count; i++) {
		if (nomen_armed_handles[i] == handle) return;
	}
	if (nomen_armed_count < 128) nomen_armed_handles[nomen_armed_count++] = handle;
	Class Tc = objc_getClass("NomenViewClickTarget");
	if (!Tc) {
		Tc = objc_allocateClassPair(objc_getClass("NSObject"), "NomenViewClickTarget", 0);
		if (Tc) {
			class_addMethod(Tc, sel_registerName("viewClickGesture:"), (IMP)nomen_view_click_gesture, "v@:@");
			objc_registerClassPair(Tc);
		}
	}
	if (!Tc) return;
	id target = ((id(*)(id, SEL))objc_msgSend)((id)Tc, sel_registerName("new"));
	id rec = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSClickGestureRecognizer"), sel_registerName("alloc"));
	rec = ((id(*)(id, SEL, id, SEL))objc_msgSend)(
		rec, sel_registerName("initWithTarget:action:"), (id)target, sel_registerName("viewClickGesture:"));
	((void(*)(id, SEL, id))objc_msgSend)((id)handle, sel_registerName("addGestureRecognizer:"), (id)rec);
}


void fast_gui_Alert_init(struct Alert *self) {
	fast_ready();
	id alert = ((id(*)(id, SEL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSAlert"), sel_registerName("alloc")),
		sel_registerName("init"));
	self->handle = (uint64_t)alert;
}

static void fast_gui_Alert_set_title_(struct Alert *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setMessageText:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Alert_set_title(struct Alert *self, char *title_ptr, long long title_len) { fast_gui_Alert_set_title_(self, (nomen_string){ title_ptr, title_len }); }
static nomen_string fast_gui_Alert_title_(struct Alert *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("messageText"));
	if (!str) return (nomen_string){ strdup(""), 0 };
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_Alert_title(struct Alert *self, nomen_string *to) { *to = fast_gui_Alert_title_(self); }
static void fast_gui_Alert_set_message_(struct Alert *self, nomen_string message) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setInformativeText:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), message.ptr));
}

void fast_gui_Alert_set_message(struct Alert *self, char *message_ptr, long long message_len) { fast_gui_Alert_set_message_(self, (nomen_string){ message_ptr, message_len }); }
static nomen_string fast_gui_Alert_message_(struct Alert *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("informativeText"));
	if (!str) return (nomen_string){ strdup(""), 0 };
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_Alert_message(struct Alert *self, nomen_string *to) { *to = fast_gui_Alert_message_(self); }
static void fast_gui_Alert_add_button_(struct Alert *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("addButtonWithTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Alert_add_button(struct Alert *self, char *title_ptr, long long title_len) { fast_gui_Alert_add_button_(self, (nomen_string){ title_ptr, title_len }); }
long long fast_gui_Alert_button_count(struct Alert *self) {
	fast_ready();
	id buttons = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("buttons"));
	return (int)((long long(*)(id, SEL))objc_msgSend)(buttons, sel_registerName("count"));
}

long long fast_gui_Alert_run(struct Alert *self) {
	fast_ready();
	long long code = ((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("runModal"));
	return (int)(code - 1000); // NSModalResponseOK = 1000 + button index
}

void fast_gui_Alert_destroy(struct Alert *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

static void fast_gui_Button_init_(struct Button *self, struct Window *window, nomen_string title) {
	fast_ready();
	id btn = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSButton"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 100, 32));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(
		btn, sel_registerName("setButtonType:"), 1); // NSPushInButton = 1 (momentary push)
	((void(*)(id, SEL, id))objc_msgSend)(
		btn, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), btn);
	self->handle = (uint64_t)btn;

	nomen_control_arm_clicks((unsigned long long)btn);
}

void fast_gui_Button_init(struct Button *self, struct Window *window, char *title_ptr, long long title_len) { fast_gui_Button_init_(self, window, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Button_set_frame(struct Button *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_Button_set_title_(struct Button *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Button_set_title(struct Button *self, char *title_ptr, long long title_len) { fast_gui_Button_set_title_(self, (nomen_string){ title_ptr, title_len }); }
static nomen_string fast_gui_Button_get_title_(struct Button *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("title"));
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_Button_get_title(struct Button *self, nomen_string *to) { *to = fast_gui_Button_get_title_(self); }
void fast_gui_Button_set_hidden(struct Button *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

long long fast_gui_Button_is_hidden(struct Button *self) {
	fast_ready();
	BOOL hidden = ((BOOL(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("isHidden"));
	return hidden ? 1 : 0;
}

void fast_gui_Button_destroy(struct Button *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

unsigned long long fast_gui_Canvas_create(unsigned long long window) {
	fast_ready();
	@autoreleasepool {
		Class c = nomen_canvas_class();
		NSView *v = [[c alloc] initWithFrame:NSMakeRect(0, 0, 100, 100)];
		NomenCanvasState *s = (calloc)(1, sizeof(NomenCanvasState));
		*(NomenCanvasState **)((char *)v + nomen_canvas_state_offset) = s;
		NSWindow *w = (NSWindow *)window;
		if (w) [[w contentView] addSubview:v];
		nomen_canvas_backing(v);
		return (uint64_t)v;
	}
}

void fast_gui_Canvas_set_frame(struct Canvas *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	@autoreleasepool {
		NSView *v = (NSView *)self->handle;
		if (!v) return;
		[v setFrame:NSMakeRect(x, y, width, height)];
		nomen_canvas_backing(v);
		[v setNeedsDisplay:YES];
	}
}

long long fast_gui_Canvas_width(struct Canvas *self) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_backing((id)self->handle);
	return s ? s->width : 0;
}

long long fast_gui_Canvas_height(struct Canvas *self) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_backing((id)self->handle);
	return s ? s->height : 0;
}

long long fast_gui_Canvas_take_resized(struct Canvas *self) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_backing((id)self->handle);
	if (!s || !s->resized) return 0;
	s->resized = 0;
	return 1;
}

void fast_gui_Canvas_fill_rect(struct Canvas *self, double x, double y, double width, double height, long long rgb) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_backing((id)self->handle);
	if (!s || !s->ctx) return;
	CGContextSetRGBFillColor(s->ctx, nomen_canvas_channel(rgb, 16), nomen_canvas_channel(rgb, 8),
		nomen_canvas_channel(rgb, 0), 1.0);
	CGContextFillRect(s->ctx, CGRectMake(x, y, width, height));
}

static void fast_gui_Canvas_text_at_(unsigned long long handle, double x, double y, nomen_string text, unsigned long long face, double kern, long long rgb) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_backing((id)handle);
	if (!s || !s->ctx || !face || text.len == 0) return;
	@autoreleasepool {
		NSString *str = [[[NSString alloc] initWithBytes:text.ptr length:(NSUInteger)text.len
			encoding:NSUTF8StringEncoding] autorelease];
		if (!str) return;
		NSColor *color = [NSColor colorWithSRGBRed:nomen_canvas_channel(rgb, 16)
			green:nomen_canvas_channel(rgb, 8) blue:nomen_canvas_channel(rgb, 0) alpha:1.0];
		NSDictionary *attrs = @{
			NSFontAttributeName: (NSFont *)face,
			NSForegroundColorAttributeName: color,
			NSKernAttributeName: @(kern),
			NSLigatureAttributeName: @0,
		};
		[NSGraphicsContext saveGraphicsState];
		[NSGraphicsContext setCurrentContext:s->gctx];
		[str drawAtPoint:NSMakePoint(x, y) withAttributes:attrs];
		[NSGraphicsContext restoreGraphicsState];
	}
}

void fast_gui_Canvas_text_at(unsigned long long handle, double x, double y, char *text_ptr, long long text_len, unsigned long long face, double kern, long long rgb) { fast_gui_Canvas_text_at_(handle, x, y, (nomen_string){ text_ptr, text_len }, face, kern, rgb); }
void fast_gui_Canvas_invalidate(struct Canvas *self) {
	fast_ready();
	[(NSView *)self->handle setNeedsDisplay:YES];
}

void fast_gui_Canvas_invalidate_rect(struct Canvas *self, double x, double y, double width, double height) {
	fast_ready();
	[(NSView *)self->handle setNeedsDisplayInRect:NSMakeRect(x, y, width, height)];
}

void fast_gui_Canvas_focus(struct Canvas *self) {
	fast_ready();
	NSView *v = (NSView *)self->handle;
	[[v window] makeFirstResponder:v];
}

long long fast_gui_Canvas_is_focused(struct Canvas *self) {
	fast_ready();
	NSView *v = (NSView *)self->handle;
	return v && [[v window] firstResponder] == v;
}

long long fast_gui_Canvas_pixel(struct Canvas *self, long long x, long long y) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_backing((id)self->handle);
	if (!s || !s->ctx || x < 0 || y < 0 || x >= s->width || y >= s->height) return -1;
	long px = (long)((x + 0.5) * s->scale), py = (long)((y + 0.5) * s->scale);
	const unsigned char *row = (const unsigned char *)CGBitmapContextGetData(s->ctx)
		+ py * (long)CGBitmapContextGetBytesPerRow(s->ctx);
	const unsigned char *p = row + px * 4;
	// BGRA in memory (32-bit little-endian, alpha first); opaque, so no unpremultiply.
	return ((long)p[2] << 16) | ((long)p[1] << 8) | (long)p[0];
}

long long fast_gui_Canvas_next_event(unsigned long long handle) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_state((id)handle);
	if (!s || s->q_len == 0) return 0;
	nomen_canvas_event_free(&s->cur);
	s->cur = s->q[s->q_head];
	s->q_head = (s->q_head + 1) % s->q_cap;
	s->q_len--;
	return 1;
}

long long fast_gui_Canvas_event_int(unsigned long long handle, long long which) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_state((id)handle);
	if (!s) return 0;
	switch (which) {
		case 0: return s->cur.kind;
		case 1: return s->cur.button;
		case 2: return s->cur.clicks;
		case 3: return s->cur.mods;
		case 4: return s->cur.key_code;
		default: return s->cur.repeat;
	}
}

double fast_gui_Canvas_event_float(unsigned long long handle, long long which) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_state((id)handle);
	if (!s) return 0.0;
	switch (which) {
		case 0: return s->cur.x;
		case 1: return s->cur.y;
		case 2: return s->cur.dx;
		default: return s->cur.dy;
	}
}

static nomen_string fast_gui_Canvas_event_text_(unsigned long long handle, long long base) {
	fast_ready();
	NomenCanvasState *s = nomen_canvas_state((id)handle);
	const char *p = s ? (base ? s->cur.base : s->cur.text) : NULL;
	if (!p) p = "";
	return (nomen_string){ strdup(p), (long)strlen(p) };
}

void fast_gui_Canvas_event_text(unsigned long long handle, long long base, nomen_string *to) { *to = fast_gui_Canvas_event_text_(handle, base); }
void fast_gui_Canvas_destroy(struct Canvas *self) {
	fast_ready();
	if (self->handle) {
		NSView *v = (NSView *)self->handle;
		nomen_canvas_free_state(v);
		[v removeFromSuperview];
		[v release];
		self->handle = 0;
	}
}

void fast_gui_CheckBox_init(struct CheckBox *self, struct Window *window) {
	fast_ready();
	id cb = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSButton"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 24));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(
		cb, sel_registerName("setButtonType:"), 3); // NSSwitchButton = 3
	((void(*)(id, SEL, long long))objc_msgSend)(
		cb, sel_registerName("setState:"), 0);       // NSControlStateValueOff = 0
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), cb);
	self->handle = (uint64_t)cb;

	nomen_control_arm_clicks((unsigned long long)cb);
}

void fast_gui_CheckBox_set_frame(struct CheckBox *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_CheckBox_set_title_(struct CheckBox *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_CheckBox_set_title(struct CheckBox *self, char *title_ptr, long long title_len) { fast_gui_CheckBox_set_title_(self, (nomen_string){ title_ptr, title_len }); }
void fast_gui_CheckBox_set_checked(struct CheckBox *self, long long checked) {
	fast_ready();
	((void(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("setState:"),
		checked ? 1 : 0); // NSControlStateValueOn = 1, Off = 0
}

long long fast_gui_CheckBox_is_checked(struct CheckBox *self) {
	fast_ready();
	long long state = ((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("state"));
	return state == 1; // NSControlStateValueOn = 1
}

void fast_gui_CheckBox_set_hidden(struct CheckBox *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_CheckBox_destroy(struct CheckBox *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

static nomen_string fast_gui_Clipboard_read_text_(void) {
	fast_ready();
	@autoreleasepool {
		NSString *s = [[NSPasteboard generalPasteboard] stringForType:NSPasteboardTypeString];
		const char *p = s ? [s UTF8String] : "";
		if (!p) p = "";
		return (nomen_string){ strdup(p), (long)strlen(p) };
	}
}

void fast_gui_Clipboard_read_text(nomen_string *to) { *to = fast_gui_Clipboard_read_text_(); }
static void fast_gui_Clipboard_write_text_(nomen_string text) {
	fast_ready();
	@autoreleasepool {
		NSString *s = [[[NSString alloc] initWithBytes:text.ptr length:(NSUInteger)text.len
			encoding:NSUTF8StringEncoding] autorelease];
		if (!s) return;
		NSPasteboard *pb = [NSPasteboard generalPasteboard];
		[pb clearContents];
		[pb setString:s forType:NSPasteboardTypeString];
	}
}

void fast_gui_Clipboard_write_text(char *text_ptr, long long text_len) { fast_gui_Clipboard_write_text_((nomen_string){ text_ptr, text_len }); }
void fast_gui_ColorPicker_init(struct ColorPicker *self, struct Window *window) {
	fast_ready();
	id well = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSColorWell"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 44, 24));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), well);
	self->handle = (uint64_t)well;
}

void fast_gui_ColorPicker_set_frame(struct ColorPicker *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_ColorPicker_set_rgb(struct ColorPicker *self, long long red, long long green, long long blue) {
	fast_ready();
	id color = ((id(*)(id, SEL, double, double, double, double))objc_msgSend)(
		(id)objc_getClass("NSColor"), sel_registerName("colorWithCalibratedRed:green:blue:alpha:"),
		(double)red / 255.0, (double)green / 255.0, (double)blue / 255.0, 1.0);
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setColor:"), color);
}

static struct Rgb fast_gui_ColorPicker_rgb_(struct ColorPicker *self) {
	fast_ready();
	id color = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("color"));
	double r = 0, g = 0, b = 0, a = 0;
	((void(*)(id, SEL, double*, double*, double*, double*))objc_msgSend)(
		color, sel_registerName("getRed:green:blue:alpha:"), &r, &g, &b, &a);
	struct Rgb result;
	result.red = (int)(r * 255.0 + 0.5);
	result.green = (int)(g * 255.0 + 0.5);
	result.blue = (int)(b * 255.0 + 0.5);
	return result;
}

void fast_gui_ColorPicker_rgb(struct ColorPicker *self, struct Rgb *to) { *to = fast_gui_ColorPicker_rgb_(self); }
void fast_gui_ColorPicker_set_hidden(struct ColorPicker *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_ColorPicker_destroy(struct ColorPicker *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_ComboBox_init(struct ComboBox *self, struct Window *window) {
	fast_ready();
	id cb = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSComboBox"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 26));
	((void(*)(id, SEL, BOOL))objc_msgSend)(cb, sel_registerName("setCompletes:"), 1);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), cb);

	nomen_control_arm_selects((unsigned long long)cb);
	self->handle = (uint64_t)cb;
}

void fast_gui_ComboBox_set_frame(struct ComboBox *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_ComboBox_add_item_(struct ComboBox *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("addItemWithObjectValue:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_ComboBox_add_item(struct ComboBox *self, char *title_ptr, long long title_len) { fast_gui_ComboBox_add_item_(self, (nomen_string){ title_ptr, title_len }); }
void fast_gui_ComboBox_remove_all(struct ComboBox *self) {
	fast_ready();
	((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeAllItems"));
}

long long fast_gui_ComboBox_item_count(struct ComboBox *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("numberOfItems"));
}

static nomen_string fast_gui_ComboBox_item_(struct ComboBox *self, long long index) {
	fast_ready();
	id value = ((id(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("itemObjectValueAtIndex:"), (long long)index);
	if (!value) return (nomen_string){ strdup(""), 0 };
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(value, sel_registerName("UTF8String"));
	if (!cstr) return (nomen_string){ strdup(""), 0 };
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_ComboBox_item(struct ComboBox *self, long long index, nomen_string *to) { *to = fast_gui_ComboBox_item_(self, index); }
static nomen_string fast_gui_ComboBox_get_text_(struct ComboBox *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("stringValue"));
	if (!str) return (nomen_string){ strdup(""), 0 };
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(str, sel_registerName("UTF8String"));
	if (!cstr) return (nomen_string){ strdup(""), 0 };
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_ComboBox_get_text(struct ComboBox *self, nomen_string *to) { *to = fast_gui_ComboBox_get_text_(self); }
static void fast_gui_ComboBox_set_text_(struct ComboBox *self, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setStringValue:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_ComboBox_set_text(struct ComboBox *self, char *text_ptr, long long text_len) { fast_gui_ComboBox_set_text_(self, (nomen_string){ text_ptr, text_len }); }
long long fast_gui_ComboBox_selected_index(struct ComboBox *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("indexOfSelectedItem"));
}

long long fast_gui_ComboBox_take_select(struct ComboBox *self) {
	fast_ready();
	extern long long nomen_select_take(unsigned long long);
	return (long long)nomen_select_take((unsigned long long)self->handle);
}

void fast_gui_ComboBox_set_selected(struct ComboBox *self, long long index) {
	fast_ready();
	((void(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("selectItemAtIndex:"), (long long)index);
}

void fast_gui_ComboBox_set_hidden(struct ComboBox *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_ComboBox_destroy(struct ComboBox *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

long long fast_gui_is_visible(unsigned long long handle) {
	fast_ready();
	if (handle == 0) return true;
	BOOL hidden = ((BOOL(*)(id, SEL))objc_msgSend)((id)handle, sel_registerName("isHidden"));
	return !hidden;
}

void fast_gui_apply_frame(unsigned long long handle, long long x, long long y, long long w, long long h, long long content_w, long long content_h, long long flex) {
	fast_ready();
	// AppKit runs its own blocking tracking loop during a live window resize,
	// so the manual event loop can't re-layout mid-drag. Give the control an
	// autoresizing mask so AppKit repositions it live: pin to the nearest
	// vertical edge (top=NSViewMinYMargin 8 / bottom=NSViewMaxYMargin 32) to
	// respect the top-left-origin layout instead of AppKit's default
	// bottom-left pin, and let wide controls grow with the content width
	// (NSViewWidthSizable 2). A GROW-driven leaf is the exception: it is the
	// layout's flexible region, so it gets the matching sizable bit (see the
	// `flex` argument) and resizes live with the window; every other control's
	// height comes from the layout pass, not the window. AppKit's result
	// matches what layout() computes, so the post-drag relayout only fixes up
	// cells AppKit can't (column reflow for sub-full-width children).
	unsigned long long mask = (y * 2 < content_h) ? 8UL : 32UL;
	if (w * 10 >= content_w * 8) mask |= 2UL;
	// flex: 1 = width-flexible (HStack grow), 2 = height-flexible (VStack
	// grow) — the region AppKit resizes live during a window drag.
	if (flex == 1) mask |= 2UL;
	if (flex == 2) mask |= 16UL;
	((void(*)(id, SEL, unsigned long long))objc_msgSend)((id)handle, sel_registerName("setAutoresizingMask:"), mask);
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(
			(double)x, (double)(content_h - y - h), (double)w, (double)h));
}

static struct _Tuple_int_int fast_gui_native_intrinsic_(unsigned long long handle) {
	fast_ready();
	if (handle == 0) {
		struct _Tuple_int_int r;
		r._0 = 0;
		r._1 = 0;
		return r;
	}
	CGSize sz = ((CGSize(*)(id, SEL))objc_msgSend)((id)handle, sel_registerName("intrinsicContentSize"));
	int w = (sz.width < 0 || sz.width > 100000) ? 0 : (int)sz.width;
	int h = (sz.height < 0 || sz.height > 100000) ? 0 : (int)sz.height;
	struct _Tuple_int_int r;
	r._0 = w;
	r._1 = h;
	return r;
}

void fast_gui_native_intrinsic(unsigned long long handle, struct _Tuple_int_int *to) { *to = fast_gui_native_intrinsic_(handle); }
static nomen_string fast_gui_native_frame_(unsigned long long handle) {
	fast_ready();
	if (handle == 0) return (nomen_string){ (char*)"0,0,0,0", 7 };
	CGRect r = ((CGRect(*)(id, SEL))objc_msgSend)((id)handle, sel_registerName("frame"));
	char buf[96];
	snprintf(buf, sizeof(buf), "%lld,%lld,%lld,%lld",
		(long long)r.origin.x, (long long)r.origin.y, (long long)r.size.width, (long long)r.size.height);
	char *dup = strdup(buf);
	return (nomen_string){ dup, (long long)strlen(dup) };
}

void fast_gui_native_frame(unsigned long long handle, nomen_string *to) { *to = fast_gui_native_frame_(handle); }
void fast_gui_Container_set_resize_callback(struct Container *self, struct Window *win) {
	fast_ready();
	nomen_set_resize_target(self, win);
	Class Dc = nomen_delegate_class();
	if (Dc) {
		id delegate = ((id(*)(id, SEL))objc_msgSend)((id)Dc, sel_registerName("alloc"));
		delegate = ((id(*)(id, SEL))objc_msgSend)(delegate, sel_registerName("init"));
		((void(*)(id, SEL, id))objc_msgSend)((id)win->handle, sel_registerName("setDelegate:"), delegate);
		// Also the NSApp delegate (Dock reopen), and the app menu with
		// its Quit ⌘Q item — installed once per process.
		nomen_install_app_menu(delegate);
	}
}

void fast_gui_Container_arm_resize_delegate(struct Window *win) {
	fast_ready();
	Class Dc = nomen_delegate_class();
	if (Dc) {
		id delegate = ((id(*)(id, SEL))objc_msgSend)((id)Dc, sel_registerName("alloc"));
		delegate = ((id(*)(id, SEL))objc_msgSend)(delegate, sel_registerName("init"));
		((void(*)(id, SEL, id))objc_msgSend)((id)win->handle, sel_registerName("setDelegate:"), delegate);
		// Also the NSApp delegate (Dock reopen), and the app menu with
		// its Quit ⌘Q item — installed once per process.
		nomen_install_app_menu(delegate);
	}
}

void fast_gui_Container_set_document(struct Container *self, unsigned long long sv, unsigned long long doc) {
	fast_ready();
	nomen_scroll_register(sv, doc, (void *)self);
}

void fast_gui_Container_set_pane(struct Container *self, unsigned long long pane_handle) {
	fast_ready();
	nomen_pane_register((void *)self, pane_handle);
}

long long fast_gui_Container_take_right_click(void) {
	fast_ready();

	return nomen_window_had_right_click();
}

long long fast_gui_Container_take_mouse_down(void) {
	fast_ready();
	extern int nomen_last_click_button;
	return nomen_last_click_button != 0;
}

long long fast_gui_Container_take_double_click(void) {
	fast_ready();
	extern int nomen_last_click_button;
	extern int nomen_last_click_count;
	return nomen_last_click_button == 1 && nomen_last_click_count == 2;
}

long long fast_gui_Container_take_key_down(void) {
	fast_ready();
	extern int nomen_last_key_code;
	return nomen_last_key_code != -1;
}

long long fast_gui_Container_take_key_up(void) {
	fast_ready();
	extern int nomen_last_key_up_code;
	return nomen_last_key_up_code != -1;
}

long long fast_gui_Container_take_mouse_move(void) {
	fast_ready();
	extern int nomen_last_mouse_move_x;
	return nomen_last_mouse_move_x != -1;
}

long long fast_gui_Container_take_resize(void) {
	fast_ready();
	extern int nomen_last_resized;
	return nomen_last_resized != 0;
}

void fast_gui_nomen_scroll_thunk(struct Container *grid, unsigned long long sv, unsigned long long doc, struct Window *win, long long first) {
	fast_ready();

	id ssv = (id)sv;
	id sdoc = (id)doc;
	id win_cv = ((id(*)(id, SEL))objc_msgSend)((id)win->handle, sel_registerName("contentView"));
	CGRect win_frame = ((CGRect(*)(id, SEL))objc_msgSend)(win_cv, sel_registerName("frame"));
	nm__Tuple_int_int cs = nomen_scroll_measure(grid, (long long)win_frame.size.width - fast_gui_call(2, grid, 0, 0) * 2);
	id clip = ((id(*)(id, SEL))objc_msgSend)(ssv, sel_registerName("contentView"));
	CGRect clip_bounds = ((CGRect(*)(id, SEL))objc_msgSend)(clip, sel_registerName("bounds"));
	double frame_h = (double)cs._1;
	if (frame_h < clip_bounds.size.height) frame_h = clip_bounds.size.height;
	((void(*)(id, SEL, CGSize))objc_msgSend)(sdoc, sel_registerName("setFrameSize:"),
		((CGSize(*)(double, double))CGSizeMake)((double)cs._0, frame_h));
	if (first == 1) {
		CGPoint origin = ((CGPoint(*)(double, double))CGPointMake)(0, frame_h - clip_bounds.size.height);
		((void(*)(id, SEL, CGPoint))objc_msgSend)(clip, sel_registerName("setBoundsOrigin:"), origin);
		((void(*)(id, SEL, id))objc_msgSend)(ssv, sel_registerName("reflectScrolledClipView:"), clip);
	}


	nm_Window doc_win;

	doc_win.handle = doc;
	nomen_layout_thunk((struct Container *)grid, (struct Window *)&doc_win);
}

void nomen_scroll_thunk(struct Container *grid, unsigned long long sv, unsigned long long doc, struct Window *win, long long first) { fast_gui_nomen_scroll_thunk(grid, sv, doc, win, first); }
void fast_gui_nomen_control_arm_clicks(unsigned long long handle) {
	fast_ready();
	nomen_click_arm(handle);
}

void nomen_control_arm_clicks(unsigned long long handle) { fast_gui_nomen_control_arm_clicks(handle); }
long long fast_gui_nomen_control_take_click(unsigned long long handle) {
	fast_ready();
	extern long long nomen_click_take(unsigned long long);
	return (long long)nomen_click_take(handle);
}

long long nomen_control_take_click(unsigned long long handle) { return fast_gui_nomen_control_take_click(handle); }
void fast_gui_nomen_control_arm_selects(unsigned long long handle) {
	fast_ready();
	nomen_select_arm(handle);
}

void nomen_control_arm_selects(unsigned long long handle) { fast_gui_nomen_control_arm_selects(handle); }
void fast_gui_nomen_control_arm_submits(unsigned long long handle) {
	fast_ready();
	nomen_submit_arm(handle);
}

void nomen_control_arm_submits(unsigned long long handle) { fast_gui_nomen_control_arm_submits(handle); }
long long fast_gui_nomen_control_take_select(unsigned long long handle) {
	fast_ready();
	extern long long nomen_select_take(unsigned long long);
	return (long long)nomen_select_take(handle);
}

long long nomen_control_take_select(unsigned long long handle) { return fast_gui_nomen_control_take_select(handle); }
void fast_gui_DatePicker_init(struct DatePicker *self, struct Window *window) {
	fast_ready();
	id dp = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSDatePicker"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 140, 32));
	((void(*)(id, SEL, long long))objc_msgSend)(
		dp, sel_registerName("setDatePickerStyle:"), 0); // NSDatePickerStyleTextFieldAndStepper = 0
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(
		dp, sel_registerName("setDatePickerElements:"), 0x1cUL); // Year|Month|Day
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), dp);
	self->handle = (uint64_t)dp;
}

void fast_gui_DatePicker_set_frame(struct DatePicker *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_DatePicker_set_time(struct DatePicker *self, long long seconds) {
	fast_ready();
	id date = ((id(*)(id, SEL, double))objc_msgSend)(
		(id)objc_getClass("NSDate"), sel_registerName("dateWithTimeIntervalSince1970:"), (double)seconds);
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setDateValue:"), date);
}

long long fast_gui_DatePicker_time(struct DatePicker *self) {
	fast_ready();
	id date = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("dateValue"));
	double since = ((double(*)(id, SEL))objc_msgSend)(
		date, sel_registerName("timeIntervalSince1970"));
	return (long long)since;
}

void fast_gui_DatePicker_set_hidden(struct DatePicker *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_DatePicker_destroy(struct DatePicker *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

static unsigned long long fast_gui_Font_load_(nomen_string name, double size, long long traits) {
	fast_ready();
	@autoreleasepool {
		NSFont *f = nil;
		if (name.len > 0) {
			NSString *n = [[[NSString alloc] initWithBytes:name.ptr length:(NSUInteger)name.len
				encoding:NSUTF8StringEncoding] autorelease];
			if (n) f = [NSFont fontWithName:n size:size];
		}
		if (!f) f = [NSFont monospacedSystemFontOfSize:size weight:NSFontWeightRegular];
		if (traits) {
			NSFontTraitMask mask = 0;
			if (traits & 1) mask |= NSItalicFontMask;
			if (traits & 2) mask |= NSBoldFontMask;
			NSFont *t = [[NSFontManager sharedFontManager] convertFont:f toHaveTrait:mask];
			if (t) f = t;
		}
		return (uint64_t)[f retain];
	}
}

unsigned long long fast_gui_Font_load(char *name_ptr, long long name_len, double size, long long traits) { return fast_gui_Font_load_((nomen_string){ name_ptr, name_len }, size, traits); }
double fast_gui_Font_metric(unsigned long long font, long long which) {
	fast_ready();
	@autoreleasepool {
		NSFont *f = (NSFont *)font;
		if (!f) return 0.0;
		double advance = [@"M" sizeWithAttributes:@{ NSFontAttributeName: f }].width;
		switch (which) {
			case 0: return ceil(advance);
			case 1: return ceil(f.ascender - f.descender + f.leading);
			case 2: return f.ascender;
			default: return advance;
		}
	}
}

static void fast_gui_GroupBox_init_(struct GroupBox *self, struct Window *window, nomen_string title) {
	fast_ready();
	id box = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSBox"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 240, 120));
	((void(*)(id, SEL, long long))objc_msgSend)(
		box, sel_registerName("setBoxType:"), 0); // NSBoxPrimary = 0
	((void(*)(id, SEL, id))objc_msgSend)(
		box, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), box);
	self->handle = (uint64_t)box;
}

void fast_gui_GroupBox_init(struct GroupBox *self, struct Window *window, char *title_ptr, long long title_len) { fast_gui_GroupBox_init_(self, window, (nomen_string){ title_ptr, title_len }); }
void fast_gui_GroupBox_set_frame(struct GroupBox *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_GroupBox_set_title_(struct GroupBox *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_GroupBox_set_title(struct GroupBox *self, char *title_ptr, long long title_len) { fast_gui_GroupBox_set_title_(self, (nomen_string){ title_ptr, title_len }); }
static nomen_string fast_gui_GroupBox_get_title_(struct GroupBox *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("title"));
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_GroupBox_get_title(struct GroupBox *self, nomen_string *to) { *to = fast_gui_GroupBox_get_title_(self); }
long long fast_gui_GroupBox_box_type(struct GroupBox *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("boxType"));
}

void fast_gui_GroupBox_set_hidden(struct GroupBox *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_GroupBox_destroy(struct GroupBox *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_ImageView_init(struct ImageView *self, struct Window *window) {
	fast_ready();
	id iv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSImageView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 64, 64));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), iv);
	self->handle = (uint64_t)iv;
}

void fast_gui_ImageView_set_frame(struct ImageView *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_ImageView_set_path_(struct ImageView *self, nomen_string path) {
	fast_ready();
	id path_str = ((id(*)(id, SEL, const char*))objc_msgSend)(
		(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), path.ptr);
	id img = ((id(*)(id, SEL, id))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSImage"), sel_registerName("alloc")),
		sel_registerName("initWithContentsOfFile:"), path_str);
	((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("setImage:"), img);
	if (img) ((void(*)(id, SEL))objc_msgSend)(img, sel_registerName("release"));
}

void fast_gui_ImageView_set_path(struct ImageView *self, char *path_ptr, long long path_len) { fast_gui_ImageView_set_path_(self, (nomen_string){ path_ptr, path_len }); }
static void fast_gui_ImageView_set_symbol_(struct ImageView *self, nomen_string name) {
	fast_ready();
	id img = ((id(*)(id, SEL, id, id))objc_msgSend)(
		(id)objc_getClass("NSImage"), sel_registerName("imageWithSystemSymbolName:accessibilityDescription:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), name.ptr),
		(id)0);
	((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("setImage:"), img);
}

void fast_gui_ImageView_set_symbol(struct ImageView *self, char *name_ptr, long long name_len) { fast_gui_ImageView_set_symbol_(self, (nomen_string){ name_ptr, name_len }); }
long long fast_gui_ImageView_has_image(struct ImageView *self) {
	fast_ready();
	id img = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("image"));
	return img != (id)0 ? 1 : 0;
}

void fast_gui_ImageView_set_hidden(struct ImageView *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_ImageView_destroy(struct ImageView *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_LevelIndicator_init(struct LevelIndicator *self, struct Window *window) {
	fast_ready();
	id li = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSLevelIndicator"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 80, 22));
	((void(*)(id, SEL, long long))objc_msgSend)(
		li, sel_registerName("setLevelIndicatorStyle:"), 3); // NSRatingLevelIndicatorStyle = 3
	((void(*)(id, SEL, double))objc_msgSend)(li, sel_registerName("setMinValue:"), 0.0);
	((void(*)(id, SEL, double))objc_msgSend)(li, sel_registerName("setMaxValue:"), 5.0);
	((void(*)(id, SEL, double))objc_msgSend)(li, sel_registerName("setDoubleValue:"), 0.0);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), li);
	self->handle = (uint64_t)li;
}

void fast_gui_LevelIndicator_set_frame(struct LevelIndicator *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_LevelIndicator_set_style(struct LevelIndicator *self, long long style) {
	fast_ready();
	((void(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("setLevelIndicatorStyle:"), (long long)style);
}

void fast_gui_LevelIndicator_set_max(struct LevelIndicator *self, double max) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setMaxValue:"), max);
}

void fast_gui_LevelIndicator_set_value(struct LevelIndicator *self, double value) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setDoubleValue:"), value);
}

double fast_gui_LevelIndicator_value(struct LevelIndicator *self) {
	fast_ready();
	return ((double(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("doubleValue"));
}

double fast_gui_LevelIndicator_max(struct LevelIndicator *self) {
	fast_ready();
	return ((double(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("maxValue"));
}

void fast_gui_LevelIndicator_set_hidden(struct LevelIndicator *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_LevelIndicator_destroy(struct LevelIndicator *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_ListView_init(struct ListView *self, struct Window *window) {
	fast_ready();
	id sv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSScrollView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 160));
	((void(*)(id, SEL, BOOL))objc_msgSend)(sv, sel_registerName("setDrawsBackground:"), 0);
	id tv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTableView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 160));
	((void(*)(id, SEL, BOOL))objc_msgSend)(tv, sel_registerName("setUsesAlternatingRowBackgroundColors:"), 0);
	((void(*)(id, SEL, double))objc_msgSend)(tv, sel_registerName("setRowHeight:"), 22.0);
	((void(*)(id, SEL, id))objc_msgSend)(tv, sel_registerName("setHeaderView:"), (id)0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(tv, sel_registerName("setAllowsColumnSelection:"), 0);
	id col = ((id(*)(id, SEL, id))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTableColumn"), sel_registerName("alloc")),
		sel_registerName("initWithIdentifier:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), "main"));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(col, sel_registerName("setResizingMask:"), 2UL);
	((void(*)(id, SEL, id))objc_msgSend)(tv, sel_registerName("addTableColumn:"), col);
	((void(*)(id, SEL))objc_msgSend)(col, sel_registerName("release"));
	if (!g_list_delegate) {
		g_list_delegate = ((id(*)(id, SEL))objc_msgSend)(nomen_list_delegate_class(), sel_registerName("new"));
	}
	((void(*)(id, SEL, id))objc_msgSend)(tv, sel_registerName("setDelegate:"), g_list_delegate);
	((void(*)(id, SEL, id))objc_msgSend)(tv, sel_registerName("setDataSource:"), g_list_delegate);
	((void(*)(id, SEL, id))objc_msgSend)(sv, sel_registerName("setDocumentView:"), tv);
	((void(*)(id, SEL))objc_msgSend)(tv, sel_registerName("release"));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), sv);
	self->handle = (uint64_t)sv;
	self->table = (uint64_t)((id(*)(id, SEL))objc_msgSend)(sv, sel_registerName("documentView"));
}

static void fast_gui_ListView_add_row_(struct ListView *self, nomen_string text) {
	fast_ready();
	nomen_list_append(text.ptr);
	((void(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("reloadData"));
}

void fast_gui_ListView_add_row(struct ListView *self, char *text_ptr, long long text_len) { fast_gui_ListView_add_row_(self, (nomen_string){ text_ptr, text_len }); }
static void fast_gui_ListView_set_row_(struct ListView *self, long long index, nomen_string text) {
	fast_ready();
	if (index < 0 || (long long)index >= g_list_count) return;
	(free)(g_list_rows[index]);
	g_list_rows[index] = (strdup)(text.ptr);
	((void(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("reloadData"));
}

void fast_gui_ListView_set_row(struct ListView *self, long long index, char *text_ptr, long long text_len) { fast_gui_ListView_set_row_(self, index, (nomen_string){ text_ptr, text_len }); }
void fast_gui_ListView_remove_row(struct ListView *self, long long index) {
	fast_ready();
	nomen_list_remove_at((long long)index);
	((void(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("reloadData"));
}

void fast_gui_ListView_clear(struct ListView *self) {
	fast_ready();
	nomen_list_clear_rows();
	((void(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("reloadData"));
}

long long fast_gui_ListView_row_count(void) {
	fast_ready();
	return (int)g_list_count;
}

static nomen_string fast_gui_ListView_row_(long long index) {
	fast_ready();
	const char *text = ((index < 0 || (long long)index >= g_list_count) || !g_list_rows[index])
		? "" : g_list_rows[index];
	return (nomen_string){ strdup(text), (long long)strlen(text) };
}

void fast_gui_ListView_row(long long index, nomen_string *to) { *to = fast_gui_ListView_row_(index); }
long long fast_gui_ListView_selected_row(struct ListView *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("selectedRow"));
}

long long fast_gui_ListView_take_select(struct ListView *self) {
	fast_ready();
	extern long long nomen_select_take(unsigned long long);
	return (long long)nomen_select_take((unsigned long long)self->table);
}

void fast_gui_ListView_select_row(struct ListView *self, long long index) {
	fast_ready();
	id indexes = ((id(*)(id, SEL, unsigned long long))objc_msgSend)(
		(id)objc_getClass("NSIndexSet"), sel_registerName("indexSetWithIndex:"),
		index < 0 ? 0UL : (unsigned long long)index);
	((void(*)(id, SEL, id, BOOL))objc_msgSend)(
		(id)self->table, sel_registerName("selectRowIndexes:byExtendingSelection:"),
		indexes, 0);
}

void fast_gui_ListView_set_hidden(struct ListView *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_ListView_set_frame(struct ListView *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_ListView_destroy(struct ListView *self) {
	fast_ready();
	nomen_list_clear_rows();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
	self->table = 0;
}

void fast_gui_Menu_init(struct Menu *self) {
	fast_ready();
	id menu = ((id(*)(id, SEL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSMenu"), sel_registerName("alloc")),
		sel_registerName("init"));
	self->handle = (uint64_t)menu;
}

static void fast_gui_Menu_add_item_(struct Menu *self, nomen_string title) {
	fast_ready();
	id menu = (id)self->handle;
	long long tag = ((long long(*)(id, SEL))objc_msgSend)(menu, sel_registerName("numberOfItems"));
	id item = ((id(*)(id, SEL, id, SEL, id))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSMenuItem"), sel_registerName("alloc")),
		sel_registerName("initWithTitle:action:keyEquivalent:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr),
		sel_registerName("nomenMenuItemAction:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), ""));
	((void(*)(id, SEL, long long))objc_msgSend)(item, sel_registerName("setTag:"), tag);
	((void(*)(id, SEL, id))objc_msgSend)(item, sel_registerName("setTarget:"), nomen_menu_target());
	((void(*)(id, SEL, id))objc_msgSend)(menu, sel_registerName("addItem:"), item);
	((void(*)(id, SEL))objc_msgSend)(item, sel_registerName("release"));
}

void fast_gui_Menu_add_item(struct Menu *self, char *title_ptr, long long title_len) { fast_gui_Menu_add_item_(self, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Menu_add_separator(struct Menu *self) {
	fast_ready();
	id sep = ((id(*)(id, SEL))objc_msgSend)(
		(id)objc_getClass("NSMenuItem"), sel_registerName("separatorItem"));
	((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("addItem:"), sep);
}

void fast_gui_Menu_attach(struct Menu *self, unsigned long long handle) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)((id)handle, sel_registerName("setMenu:"), (id)self->handle);
}

long long fast_gui_Menu_item_count(struct Menu *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("numberOfItems"));
}

long long fast_gui_Menu_clicked_item(void) {
	fast_ready();
	extern long long nomen_menu_last_tag(void);
	long long tag = nomen_menu_last_tag();
	return (int)tag;
}

long long fast_gui_Menu_take_item_select(void) {
	fast_ready();
	extern unsigned char nomen_menu_take_select(void);
	return nomen_menu_take_select();
}

long long fast_gui_Menu_selected_item(void) {
	fast_ready();
	extern long long nomen_menu_selected_tag(void);
	return (int)nomen_menu_selected_tag();
}

void fast_gui_Menu_destroy(struct Menu *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_OutlineView_init(struct OutlineView *self, struct Window *window) {
	fast_ready();
	id sv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSScrollView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 160));
	((void(*)(id, SEL, BOOL))objc_msgSend)(sv, sel_registerName("setDrawsBackground:"), 0);
	id ov = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSOutlineView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 160));
	((void(*)(id, SEL, double))objc_msgSend)(ov, sel_registerName("setRowHeight:"), 22.0);
	((void(*)(id, SEL, id))objc_msgSend)(ov, sel_registerName("setHeaderView:"), (id)0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(ov, sel_registerName("setAllowsColumnSelection:"), 0);
	id col = ((id(*)(id, SEL, id))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTableColumn"), sel_registerName("alloc")),
		sel_registerName("initWithIdentifier:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), "main"));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(col, sel_registerName("setResizingMask:"), 2UL);
	((void(*)(id, SEL, id))objc_msgSend)(ov, sel_registerName("addTableColumn:"), col);
	((void(*)(id, SEL))objc_msgSend)(col, sel_registerName("release"));
	((void(*)(id, SEL, id))objc_msgSend)(ov, sel_registerName("setDelegate:"), nomen_tree_delegate_class());
	((void(*)(id, SEL, id))objc_msgSend)(ov, sel_registerName("setDataSource:"), nomen_tree_delegate_class());
	((void(*)(id, SEL, id))objc_msgSend)(sv, sel_registerName("setDocumentView:"), ov);
	((void(*)(id, SEL))objc_msgSend)(ov, sel_registerName("release"));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), sv);
	self->handle = (uint64_t)sv;
	self->tree = (uint64_t)((id(*)(id, SEL))objc_msgSend)(sv, sel_registerName("documentView"));
}

static void fast_gui_OutlineView_add_item_(struct OutlineView *self, nomen_string text, long long parent) {
	fast_ready();
	nomen_tree_append(text.ptr, (long long)parent);
	((void(*)(id, SEL))objc_msgSend)((id)self->tree, sel_registerName("reloadData"));
}

void fast_gui_OutlineView_add_item(struct OutlineView *self, char *text_ptr, long long text_len, long long parent) { fast_gui_OutlineView_add_item_(self, (nomen_string){ text_ptr, text_len }, parent); }
void fast_gui_OutlineView_set_expanded(struct OutlineView *self, long long index, long long expanded) {
	fast_ready();
	if (index < 0 || (long long)index >= g_tree_count) return;
	((void(*)(id, SEL, id, BOOL))objc_msgSend)(
		(id)self->tree, sel_registerName("expandItem:expandChildren:"),
		nomen_tree_item((long long)index), expanded ? 1 : 0);
}

long long fast_gui_OutlineView_count(void) {
	fast_ready();
	return (int)g_tree_count;
}

long long fast_gui_OutlineView_selected_row(struct OutlineView *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)((id)self->tree, sel_registerName("selectedRow"));
}

long long fast_gui_OutlineView_take_select(struct OutlineView *self) {
	fast_ready();
	extern long long nomen_select_take(unsigned long long);
	return (long long)nomen_select_take((unsigned long long)self->tree);
}

void fast_gui_OutlineView_set_hidden(struct OutlineView *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_OutlineView_set_frame(struct OutlineView *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_OutlineView_destroy(struct OutlineView *self) {
	fast_ready();
	for (long long i = 0; i < g_tree_count; i++) {
		(free)(g_tree_text[i]);
		g_tree_text[i] = 0;
	}
	g_tree_count = 0;
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
	self->tree = 0;
}

void fast_gui_Popover_init(struct Popover *self, struct Window *window) {
	fast_ready();
	id pop = ((id(*)(id, SEL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSPopover"), sel_registerName("alloc")),
		sel_registerName("init"));
	id vc = ((id(*)(id, SEL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSViewController"), sel_registerName("alloc")),
		sel_registerName("init"));
	id content = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 120));
	((void(*)(id, SEL, id))objc_msgSend)(vc, sel_registerName("setView:"), content);
	((void(*)(id, SEL, id))objc_msgSend)(pop, sel_registerName("setContentViewController:"), vc);
	((void(*)(id, SEL, double, double))objc_msgSend)(
		pop, sel_registerName("setContentSize:"), 200.0, 120.0);
	// The window argument satisfies the Control-constructor shape; the
	// popover presents relative to an anchor view, not into the window.
	(void)window->handle;
	self->handle = (uint64_t)pop;
}

void fast_gui_Popover_set_content_size(struct Popover *self, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, double, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setContentSize:"),
		(double)width, (double)height);
}

static struct PopSize fast_gui_Popover_content_size_(struct Popover *self) {
	fast_ready();
	CGSize sz = ((CGSize(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("contentSize"));
	struct PopSize r;
	r.width = (int)sz.width;
	r.height = (int)sz.height;
	return r;
}

void fast_gui_Popover_content_size(struct Popover *self, struct PopSize *to) { *to = fast_gui_Popover_content_size_(self); }
void fast_gui_Popover_show(struct Popover *self, unsigned long long anchor) {
	fast_ready();
	id view = (id)anchor;
	CGRect bounds = ((CGRect(*)(id, SEL))objc_msgSend)(view, sel_registerName("bounds"));
	((void(*)(id, SEL, CGRect, id, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("showRelativeToRect:ofView:preferredEdge:"),
		bounds, view, 3); // NSRectEdgeMaxY = 3 (anchor above)
}

void fast_gui_Popover_dismiss(struct Popover *self) {
	fast_ready();
	((void(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("close"));
}

long long fast_gui_Popover_is_shown(struct Popover *self) {
	fast_ready();
	BOOL shown = ((BOOL(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("isShown"));
	return shown ? 1 : 0;
}

void fast_gui_Popover_destroy(struct Popover *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("close"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Progress_init(struct Progress *self, struct Window *window) {
	fast_ready();
	id bar = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSProgressIndicator"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 20));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(
		bar, sel_registerName("setControlSize:"), 1); // NSControlSizeSmall = 1
	// NSProgressIndicator defaults to indeterminate; a progress BAR starts
	// determinate with a normalized 0..1 range (the Spinner is the
	// indeterminate variant).
	((void(*)(id, SEL, BOOL))objc_msgSend)(bar, sel_registerName("setIndeterminate:"), 0);
	((void(*)(id, SEL, double))objc_msgSend)(bar, sel_registerName("setMinValue:"), 0.0);
	((void(*)(id, SEL, double))objc_msgSend)(bar, sel_registerName("setMaxValue:"), 1.0);
	((void(*)(id, SEL, double))objc_msgSend)(bar, sel_registerName("setDoubleValue:"), 0.0);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), bar);
	self->handle = (uint64_t)bar;
}

void fast_gui_Progress_set_frame(struct Progress *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_Progress_set_value(struct Progress *self, double value) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setDoubleValue:"), value);
}

double fast_gui_Progress_value(struct Progress *self) {
	fast_ready();
	return ((double(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("doubleValue"));
}

void fast_gui_Progress_set_indeterminate(struct Progress *self, long long indeterminate) {
	fast_ready();
	NSProgressIndicator *bar = (NSProgressIndicator *)self->handle;
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		bar, sel_registerName("setIndeterminate:"), indeterminate ? 1 : 0);
	if (indeterminate) {
		((void(*)(id, SEL, BOOL))objc_msgSend)(bar, sel_registerName("setUsesThreadedAnimation:"), 1);
		((void(*)(id, SEL, id))objc_msgSend)(bar, sel_registerName("startAnimation:"), (id)0);
	} else {
		((void(*)(id, SEL, id))objc_msgSend)(bar, sel_registerName("stopAnimation:"), (id)0);
	}
}

long long fast_gui_Progress_is_indeterminate(struct Progress *self) {
	fast_ready();
	BOOL flag = ((BOOL(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("isIndeterminate"));
	return flag ? 1 : 0;
}

void fast_gui_Progress_set_hidden(struct Progress *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Progress_destroy(struct Progress *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("stopAnimation:"), (id)0);
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

static void fast_gui_Radio_init_(struct Radio *self, struct Window *window, nomen_string title) {
	fast_ready();
	id rb = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSButton"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 24));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(
		rb, sel_registerName("setButtonType:"), 4); // NSRadioButton = 4
	((void(*)(id, SEL, long long))objc_msgSend)(
		rb, sel_registerName("setState:"), 0);       // NSControlStateValueOff = 0
	((void(*)(id, SEL, id))objc_msgSend)(
		rb, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), rb);
	self->handle = (uint64_t)rb;

	nomen_control_arm_clicks((unsigned long long)rb);
}

void fast_gui_Radio_init(struct Radio *self, struct Window *window, char *title_ptr, long long title_len) { fast_gui_Radio_init_(self, window, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Radio_set_frame(struct Radio *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_Radio_set_title_(struct Radio *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Radio_set_title(struct Radio *self, char *title_ptr, long long title_len) { fast_gui_Radio_set_title_(self, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Radio_set_checked(struct Radio *self, long long checked) {
	fast_ready();
	((void(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("setState:"),
		checked ? 1 : 0); // NSControlStateValueOn = 1, Off = 0
}

long long fast_gui_Radio_is_checked(struct Radio *self) {
	fast_ready();
	long long state = ((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("state"));
	return state == 1; // NSControlStateValueOn = 1
}

void fast_gui_Radio_set_hidden(struct Radio *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Radio_destroy(struct Radio *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Scrollable_init(struct Scrollable *self, struct Window *window) {
	fast_ready();
	id sv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSScrollView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 240, 160));
	((void(*)(id, SEL, BOOL))objc_msgSend)(sv, sel_registerName("setHasVerticalScroller:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(sv, sel_registerName("setDrawsBackground:"), 0);
	id doc = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)(nomen_document_view_class(), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 0, 0));
	((void(*)(id, SEL, id))objc_msgSend)(sv, sel_registerName("setDocumentView:"), doc);
	((void(*)(id, SEL))objc_msgSend)(doc, sel_registerName("release"));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), sv);
	self->handle = (uint64_t)sv;
	self->doc = (uint64_t)((id(*)(id, SEL))objc_msgSend)(sv, sel_registerName("documentView"));
}

static struct Window fast_gui_Scrollable_content_window_(struct Scrollable *self) {
	fast_ready();

	struct Window w;

	w.handle = self->doc;
	((id(*)(id, SEL))objc_msgSend)((id)self->doc, sel_registerName("retain"));
	return w;
}

void fast_gui_Scrollable_content_window(struct Scrollable *self, struct Window *to) { *to = fast_gui_Scrollable_content_window_(self); }
void fast_gui_Scrollable_set_content_size(struct Scrollable *self, long long width, long long height) {
	fast_ready();
	id clip = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("contentView"));
	CGRect clip_bounds = ((CGRect(*)(id, SEL))objc_msgSend)(clip, sel_registerName("bounds"));
	double frame_h = (double)height;
	if (frame_h < clip_bounds.size.height) frame_h = clip_bounds.size.height;
	((void(*)(id, SEL, CGSize))objc_msgSend)(
		(id)self->doc, sel_registerName("setFrameSize:"),
		((CGSize(*)(double, double))CGSizeMake)((double)width, frame_h));
}

void fast_gui_Scrollable_scroll_to_top(struct Scrollable *self) {
	fast_ready();
	id clip = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("contentView"));
	id doc = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("documentView"));
	CGRect doc_frame = ((CGRect(*)(id, SEL))objc_msgSend)(doc, sel_registerName("frame"));
	CGRect clip_bounds = ((CGRect(*)(id, SEL))objc_msgSend)(clip, sel_registerName("bounds"));
	// Set the clip's bounds origin directly — the one primitive the live
	// scroll machinery can't constrain short of the edge. The unflipped
	// document's top edge is at doc height; the visible origin sits
	// `doc_h - clip_h` up from the bottom.
	CGPoint origin = ((CGPoint(*)(double, double))CGPointMake)(
		0, doc_frame.size.height - clip_bounds.size.height);
	((void(*)(id, SEL, CGPoint))objc_msgSend)(clip, sel_registerName("setBoundsOrigin:"), origin);
	((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("reflectScrolledClipView:"), clip);
}

long long fast_gui_Scrollable_scroll_offset_y(struct Scrollable *self) {
	fast_ready();
	id clip = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("contentView"));
	id doc = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("documentView"));
	CGRect doc_frame = ((CGRect(*)(id, SEL))objc_msgSend)(doc, sel_registerName("frame"));
	CGRect clip_bounds = ((CGRect(*)(id, SEL))objc_msgSend)(clip, sel_registerName("bounds"));
	int offset = (int)(doc_frame.size.height - clip_bounds.size.height - clip_bounds.origin.y);
	return offset < 0 ? 0 : offset; // content shorter than the viewport can't scroll
}

void fast_gui_Scrollable_scroll_to_bottom(struct Scrollable *self) {
	fast_ready();
	id clip = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("contentView"));
	// Set the clip's bounds origin directly — the one primitive the live
	// scroll machinery can't constrain short of the edge. (0, 0) is the
	// unflipped document's bottom-left corner.
	((void(*)(id, SEL, CGPoint))objc_msgSend)(
		clip, sel_registerName("setBoundsOrigin:"),
		((CGPoint(*)(double, double))CGPointMake)(0, 0));
	((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("reflectScrolledClipView:"), clip);
}

void fast_gui_Scrollable_set_hidden(struct Scrollable *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Scrollable_set_frame(struct Scrollable *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_Scrollable_destroy(struct Scrollable *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
	self->doc = 0;
}

long long fast_gui_Scrollable_take_scroll(void) {
	fast_ready();
	extern double nomen_scroll_dx_acc;
	extern double nomen_scroll_dy_acc;
	return (nomen_scroll_dx_acc != 0.0) || (nomen_scroll_dy_acc != 0.0);
}

static struct _Tuple_int_int fast_gui_content_click_(struct Scrollable *scroll, long long cx, long long cy) {
	fast_ready();
	id clip = ((id(*)(id, SEL))objc_msgSend)((id)scroll->handle, sel_registerName("contentView"));
	id win = ((id(*)(id, SEL))objc_msgSend)((id)scroll->handle, sel_registerName("window"));
	id cv = ((id(*)(id, SEL))objc_msgSend)(win, sel_registerName("contentView"));
	CGRect cv_frame = ((CGRect(*)(id, SEL))objc_msgSend)(cv, sel_registerName("frame"));
	CGRect clip_bounds = ((CGRect(*)(id, SEL))objc_msgSend)(clip, sel_registerName("bounds"));
	// The visible rect in the window's content view (bottom-left origin).
	CGRect visible = ((CGRect(*)(id, SEL, CGRect, id))objc_msgSend)(
		clip, sel_registerName("convertRect:toView:"), clip_bounds, cv);
	id doc = ((id(*)(id, SEL))objc_msgSend)((id)scroll->handle, sel_registerName("documentView"));
	CGRect doc_frame = ((CGRect(*)(id, SEL))objc_msgSend)(doc, sel_registerName("frame"));
	int visible_top = (int)(cv_frame.size.height - (visible.origin.y + visible.size.height));
	int offset = (int)(doc_frame.size.height - clip_bounds.size.height - clip_bounds.origin.y);
	if (offset < 0) offset = 0;
	struct _Tuple_int_int r;
	r._0 = cx - (int)visible.origin.x + (int)clip_bounds.origin.x;
	r._1 = cy - visible_top + offset;
	return r;
}

void fast_gui_content_click(struct Scrollable *scroll, long long cx, long long cy, struct _Tuple_int_int *to) { *to = fast_gui_content_click_(scroll, cx, cy); }
void fast_gui_SearchField_init(struct SearchField *self, struct Window *window) {
	fast_ready();
	id field = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSSearchField"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 24));
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setEditable:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setSelectable:"), 1);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), field);

	nomen_control_arm_submits((unsigned long long)field);
	self->handle = (uint64_t)field;
}

void fast_gui_SearchField_set_frame(struct SearchField *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_SearchField_set_text_(struct SearchField *self, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setStringValue:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_SearchField_set_text(struct SearchField *self, char *text_ptr, long long text_len) { fast_gui_SearchField_set_text_(self, (nomen_string){ text_ptr, text_len }); }
static void fast_gui_SearchField_set_placeholder_(struct SearchField *self, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setPlaceholderString:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_SearchField_set_placeholder(struct SearchField *self, char *text_ptr, long long text_len) { fast_gui_SearchField_set_placeholder_(self, (nomen_string){ text_ptr, text_len }); }
static nomen_string fast_gui_SearchField_get_text_(struct SearchField *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("stringValue"));
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_SearchField_get_text(struct SearchField *self, nomen_string *to) { *to = fast_gui_SearchField_get_text_(self); }
long long fast_gui_SearchField_take_submit(struct SearchField *self) {
	fast_ready();
	extern long long nomen_submit_take(unsigned long long);
	return (long long)nomen_submit_take((unsigned long long)self->handle);
}

void fast_gui_SearchField_destroy(struct SearchField *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_SecureField_init(struct SecureField *self, struct Window *window) {
	fast_ready();
	id field = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSSecureTextField"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 24));
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setEditable:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setSelectable:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setBordered:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setBezeled:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setDrawsBackground:"), 1);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), field);

	nomen_control_arm_submits((unsigned long long)field);
	self->handle = (uint64_t)field;
}

void fast_gui_SecureField_set_frame(struct SecureField *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_SecureField_set_text_(struct SecureField *self, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setStringValue:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_SecureField_set_text(struct SecureField *self, char *text_ptr, long long text_len) { fast_gui_SecureField_set_text_(self, (nomen_string){ text_ptr, text_len }); }
static void fast_gui_SecureField_set_placeholder_(struct SecureField *self, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setPlaceholderString:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_SecureField_set_placeholder(struct SecureField *self, char *text_ptr, long long text_len) { fast_gui_SecureField_set_placeholder_(self, (nomen_string){ text_ptr, text_len }); }
static nomen_string fast_gui_SecureField_get_text_(struct SecureField *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("stringValue"));
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_SecureField_get_text(struct SecureField *self, nomen_string *to) { *to = fast_gui_SecureField_get_text_(self); }
long long fast_gui_SecureField_take_submit(struct SecureField *self) {
	fast_ready();
	extern long long nomen_submit_take(unsigned long long);
	return (long long)nomen_submit_take((unsigned long long)self->handle);
}

void fast_gui_SecureField_destroy(struct SecureField *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Segmented_init(struct Segmented *self, struct Window *window, long long count) {
	fast_ready();
	id seg = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSSegmentedControl"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 24));
	((void(*)(id, SEL, long long))objc_msgSend)(
		seg, sel_registerName("setSegmentCount:"), (long long)count);
	((void(*)(id, SEL, long long))objc_msgSend)(
		seg, sel_registerName("setSelectedSegment:"), 0);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), seg);

	nomen_control_arm_selects((unsigned long long)seg);
	self->handle = (uint64_t)seg;
}

void fast_gui_Segmented_set_frame(struct Segmented *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_Segmented_set_label_(struct Segmented *self, long long index, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("setLabel:forSegment:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr),
		(long long)index);
}

void fast_gui_Segmented_set_label(struct Segmented *self, long long index, char *title_ptr, long long title_len) { fast_gui_Segmented_set_label_(self, index, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Segmented_set_selected(struct Segmented *self, long long index) {
	fast_ready();
	((void(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("setSelectedSegment:"), (long long)index);
}

long long fast_gui_Segmented_selected_index(struct Segmented *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("selectedSegment"));
}

long long fast_gui_Segmented_take_select(struct Segmented *self) {
	fast_ready();
	extern long long nomen_select_take(unsigned long long);
	return (long long)nomen_select_take((unsigned long long)self->handle);
}

long long fast_gui_Segmented_count(struct Segmented *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("segmentCount"));
}

void fast_gui_Segmented_set_hidden(struct Segmented *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Segmented_destroy(struct Segmented *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Select_init(struct Select *self, struct Window *window) {
	fast_ready();
	id pop = ((id(*)(id, SEL, CGRect, BOOL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSPopUpButton"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:pullsDown:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 140, 26),
		0);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), pop);

	nomen_control_arm_selects((unsigned long long)pop);
	self->handle = (uint64_t)pop;
}

void fast_gui_Select_set_frame(struct Select *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_Select_add_item_(struct Select *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("addItemWithTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Select_add_item(struct Select *self, char *title_ptr, long long title_len) { fast_gui_Select_add_item_(self, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Select_clear_items(struct Select *self) {
	fast_ready();
	((void(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("removeAllItems"));
}

void fast_gui_Select_select_index(struct Select *self, long long index) {
	fast_ready();
	((void(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("selectItemAtIndex:"), (long long)index);
}

long long fast_gui_Select_selected_index(struct Select *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("indexOfSelectedItem"));
}

long long fast_gui_Select_take_select(struct Select *self) {
	fast_ready();
	extern long long nomen_select_take(unsigned long long);
	return (long long)nomen_select_take((unsigned long long)self->handle);
}

long long fast_gui_Select_count(struct Select *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("numberOfItems"));
}

void fast_gui_Select_set_hidden(struct Select *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Select_destroy(struct Select *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Separator_init(struct Separator *self, struct Window *window) {
	fast_ready();
	id sep = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSBox"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 4));
	((void(*)(id, SEL, long long))objc_msgSend)(
		sep, sel_registerName("setBoxType:"), 2); // NSBoxSeparator = 2
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), sep);
	self->handle = (uint64_t)sep;
}

void fast_gui_Separator_set_frame(struct Separator *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

long long fast_gui_Separator_box_type(struct Separator *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("boxType"));
}

void fast_gui_Separator_set_hidden(struct Separator *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Separator_destroy(struct Separator *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Sheet_init(struct Sheet *self, struct Window *window, long long width, long long height) {
	fast_ready();
	unsigned long long style = 1 | 2; // NSWindowStyleMaskTitled | Closable
	id sheet = ((id(*)(id, SEL, double, double, double, double, unsigned long long, unsigned long long, BOOL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSWindow"), sel_registerName("alloc")),
		sel_registerName("initWithContentRect:styleMask:backing:defer:"),
		0.0, 0.0, (double)width, (double)height,
		style, 2, 0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(sheet, sel_registerName("setReleasedWhenClosed:"), 0);
	id cv = ((id(*)(id, SEL))objc_msgSend)(sheet, sel_registerName("contentView"));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(cv, sel_registerName("setAutoresizingMask:"), 18UL);
	((void(*)(id, SEL, BOOL))objc_msgSend)(cv, sel_registerName("setAutoresizesSubviews:"), 1);
	self->handle = (uint64_t)sheet;
	self->host = window->handle;
}

static struct Window fast_gui_Sheet_content_window_(struct Sheet *self) {
	fast_ready();

	struct Window w;

	w.handle = self->handle;
	((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("retain"));
	return w;
}

void fast_gui_Sheet_content_window(struct Sheet *self, struct Window *to) { *to = fast_gui_Sheet_content_window_(self); }
static void fast_gui_Sheet_set_title_(struct Sheet *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Sheet_set_title(struct Sheet *self, char *title_ptr, long long title_len) { fast_gui_Sheet_set_title_(self, (nomen_string){ title_ptr, title_len }); }
static nomen_string fast_gui_Sheet_get_title_(struct Sheet *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("title"));
	if (!str) return (nomen_string){ strdup(""), 0 };
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_Sheet_get_title(struct Sheet *self, nomen_string *to) { *to = fast_gui_Sheet_get_title_(self); }
void fast_gui_Sheet_present(struct Sheet *self) {
	fast_ready();
	((void(*)(id, SEL, id, id, id))objc_msgSend)(
		(id)self->host, sel_registerName("beginSheet:completionHandler:"),
		(id)self->handle, (id)0, (id)0);
}

void fast_gui_Sheet_dismiss(struct Sheet *self) {
	fast_ready();
	id app = ((id(*)(id, SEL))objc_msgSend)(
		(id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
	((void(*)(id, SEL, id))objc_msgSend)(app, sel_registerName("endSheet:"), (id)self->handle);
	((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("orderOut:"), (id)0);
}

long long fast_gui_Sheet_is_presented(struct Sheet *self) {
	fast_ready();
	id attached = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->host, sel_registerName("attachedSheet"));
	return attached == (id)self->handle ? 1 : 0;
}

void fast_gui_Sheet_destroy(struct Sheet *self) {
	fast_ready();
	if (self->handle) {
		id app = ((id(*)(id, SEL))objc_msgSend)(
			(id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
		((void(*)(id, SEL, id))objc_msgSend)(app, sel_registerName("endSheet:"), (id)self->handle);
		((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("orderOut:"), (id)0);
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
	self->host = 0;
}

void fast_gui_Slider_init(struct Slider *self, struct Window *window, double min, double max) {
	fast_ready();
	id sl = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSSlider"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 120, 24));
	((void(*)(id, SEL, double))objc_msgSend)(sl, sel_registerName("setMinValue:"), min);
	((void(*)(id, SEL, double))objc_msgSend)(sl, sel_registerName("setMaxValue:"), max);
	((void(*)(id, SEL, double))objc_msgSend)(sl, sel_registerName("setDoubleValue:"), min);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), sl);
	self->handle = (uint64_t)sl;
}

void fast_gui_Slider_set_frame(struct Slider *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_Slider_set_min(struct Slider *self, double min) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setMinValue:"), min);
}

void fast_gui_Slider_set_max(struct Slider *self, double max) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setMaxValue:"), max);
}

void fast_gui_Slider_set_value(struct Slider *self, double value) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setDoubleValue:"), value);
}

double fast_gui_Slider_value(struct Slider *self) {
	fast_ready();
	return ((double(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("doubleValue"));
}

void fast_gui_Slider_set_hidden(struct Slider *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Slider_destroy(struct Slider *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Spinner_init(struct Spinner *self, struct Window *window) {
	fast_ready();
	id spin = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSProgressIndicator"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 22, 22));
	((void(*)(id, SEL, long long))objc_msgSend)(
		spin, sel_registerName("setStyle:"), 1); // NSProgressIndicatorSpinningStyle = 1
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(
		spin, sel_registerName("setControlSize:"), 1); // NSControlSizeSmall = 1
	((void(*)(id, SEL, BOOL))objc_msgSend)(spin, sel_registerName("setIndeterminate:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(spin, sel_registerName("setUsesThreadedAnimation:"), 1);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), spin);
	self->handle = (uint64_t)spin;
	self->spinning = 0;
}

void fast_gui_Spinner_set_frame(struct Spinner *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_Spinner_start(struct Spinner *self) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("startAnimation:"), (id)0);
	self->spinning = 1;
}

void fast_gui_Spinner_stop(struct Spinner *self) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("stopAnimation:"), (id)0);
	self->spinning = 0;
}

void fast_gui_Spinner_set_hidden(struct Spinner *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Spinner_destroy(struct Spinner *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("stopAnimation:"), (id)0);
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_SplitView_init(struct SplitView *self, struct Window *window, long long count, long long vertical) {
	fast_ready();
	id sv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSSplitView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 300, 160));
	((void(*)(id, SEL, BOOL))objc_msgSend)(sv, sel_registerName("setVertical:"), vertical ? 1 : 0);
	for (long long i = 0; i < (long long)count; i++) {
		id pane = ((id(*)(id, SEL, CGRect))objc_msgSend)(
			((id(*)(id, SEL))objc_msgSend)(nomen_pane_class(), sel_registerName("alloc")),
			sel_registerName("initWithFrame:"),
			((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 10, 10));
		((void(*)(id, SEL, id))objc_msgSend)(sv, sel_registerName("addSubview:"), pane);
	}
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), sv);
	((void(*)(id, SEL, id))objc_msgSend)(
		sv, sel_registerName("setDelegate:"), nomen_split_delegate());
	self->handle = (uint64_t)sv;
}

static struct Window fast_gui_SplitView_content_window_(struct SplitView *self, long long index) {
	fast_ready();
	id subviews = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("subviews"));
	id pane = ((id(*)(id, SEL, unsigned long long))objc_msgSend)(
		subviews, sel_registerName("objectAtIndex:"), (unsigned long long)index);

	struct Window w;

	w.handle = (uint64_t)pane;
	((id(*)(id, SEL))objc_msgSend)(pane, sel_registerName("retain"));
	return w;
}

void fast_gui_SplitView_content_window(struct SplitView *self, long long index, struct Window *to) { *to = fast_gui_SplitView_content_window_(self, index); }
long long fast_gui_SplitView_count(struct SplitView *self) {
	fast_ready();
	id subviews = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("subviews"));
	return (int)((long long(*)(id, SEL))objc_msgSend)(subviews, sel_registerName("count"));
}

void fast_gui_SplitView_set_position(struct SplitView *self, double position, long long divider) {
	fast_ready();
	// NSSplitView manages its panes only after a layout pass (a window
	// that has been shown); give it one explicitly so the divider move
	// has real pane frames to work from, then move the divider.
	((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("adjustSubviews"));
	((void(*)(id, SEL, double, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("setPosition:ofDividerAtIndex:"),
		position, (long long)divider);
}

double fast_gui_SplitView_position(struct SplitView *self) {
	fast_ready();
	id subviews = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("subviews"));
	if (((long long(*)(id, SEL))objc_msgSend)(subviews, sel_registerName("count")) < 1) return 0.0;
	BOOL vertical = ((BOOL(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("isVertical"));
	id first = ((id(*)(id, SEL, unsigned long long))objc_msgSend)(
		subviews, sel_registerName("objectAtIndex:"), 0UL);
	CGRect frame = ((CGRect(*)(id, SEL))objc_msgSend)(first, sel_registerName("frame"));
	return vertical ? frame.size.width : frame.size.height;
}

void fast_gui_SplitView_set_hidden(struct SplitView *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_SplitView_set_frame(struct SplitView *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_SplitView_destroy(struct SplitView *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Stepper_init(struct Stepper *self, struct Window *window) {
	fast_ready();
	id step = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSStepper"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 20, 24));
	((void(*)(id, SEL, double))objc_msgSend)(step, sel_registerName("setMinValue:"), 0.0);
	((void(*)(id, SEL, double))objc_msgSend)(step, sel_registerName("setMaxValue:"), 100.0);
	((void(*)(id, SEL, double))objc_msgSend)(step, sel_registerName("setIncrement:"), 1.0);
	((void(*)(id, SEL, double))objc_msgSend)(step, sel_registerName("setDoubleValue:"), 0.0);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), step);
	self->handle = (uint64_t)step;
}

void fast_gui_Stepper_set_frame(struct Stepper *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_Stepper_set_min(struct Stepper *self, double min) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setMinValue:"), min);
}

void fast_gui_Stepper_set_max(struct Stepper *self, double max) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setMaxValue:"), max);
}

void fast_gui_Stepper_set_increment(struct Stepper *self, double increment) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setIncrement:"), increment);
}

void fast_gui_Stepper_set_value(struct Stepper *self, double value) {
	fast_ready();
	((void(*)(id, SEL, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setDoubleValue:"), value);
}

double fast_gui_Stepper_value(struct Stepper *self) {
	fast_ready();
	return ((double(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("doubleValue"));
}

void fast_gui_Stepper_set_hidden(struct Stepper *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Stepper_destroy(struct Stepper *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Switch_init(struct Switch *self, struct Window *window) {
	fast_ready();
	id sw = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSSwitch"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 40, 22));
	((void(*)(id, SEL, long long))objc_msgSend)(
		sw, sel_registerName("setState:"), 0); // NSControlStateValueOff = 0
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), sw);
	self->handle = (uint64_t)sw;
}

void fast_gui_Switch_set_frame(struct Switch *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_Switch_set_checked(struct Switch *self, long long checked) {
	fast_ready();
	((void(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("setState:"),
		checked ? 1 : 0); // NSControlStateValueOn = 1, Off = 0
}

long long fast_gui_Switch_is_checked(struct Switch *self) {
	fast_ready();
	long long state = ((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("state"));
	return state == 1; // NSControlStateValueOn = 1
}

void fast_gui_Switch_set_hidden(struct Switch *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Switch_destroy(struct Switch *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Table_init(struct Table *self, struct Window *window, long long cols) {
	fast_ready();
	g_table_cols = (long long)cols;
	g_table_rows = 0;
	id sv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSScrollView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 300, 160));
	((void(*)(id, SEL, BOOL))objc_msgSend)(sv, sel_registerName("setDrawsBackground:"), 0);
	id tv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTableView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 300, 160));
	((void(*)(id, SEL, BOOL))objc_msgSend)(tv, sel_registerName("setUsesAlternatingRowBackgroundColors:"), 1);
	((void(*)(id, SEL, double))objc_msgSend)(tv, sel_registerName("setRowHeight:"), 22.0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(tv, sel_registerName("setAllowsColumnSelection:"), 0);
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(tv, sel_registerName("setGridStyleMask:"), 0UL);
	for (long long c = 0; c < (long long)cols; c++) {
		char ident[16];
		snprintf(ident, sizeof(ident), "col%lld", c);
		id col = ((id(*)(id, SEL, id))objc_msgSend)(
			((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTableColumn"), sel_registerName("alloc")),
			sel_registerName("initWithIdentifier:"),
			((id(*)(id, SEL, const char*))objc_msgSend)(
				(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), ident));
		((void(*)(id, SEL, unsigned long long))objc_msgSend)(col, sel_registerName("setResizingMask:"), 2UL);
		((void(*)(id, SEL, id))objc_msgSend)(tv, sel_registerName("addTableColumn:"), col);
		((void(*)(id, SEL))objc_msgSend)(col, sel_registerName("release"));
	}
	((void(*)(id, SEL, id))objc_msgSend)(tv, sel_registerName("setDelegate:"), nomen_table_delegate_class());
	((void(*)(id, SEL, id))objc_msgSend)(tv, sel_registerName("setDataSource:"), nomen_table_delegate_class());
	((void(*)(id, SEL, id))objc_msgSend)(sv, sel_registerName("setDocumentView:"), tv);
	((void(*)(id, SEL))objc_msgSend)(tv, sel_registerName("release"));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), sv);
	self->handle = (uint64_t)sv;
	self->table = (uint64_t)((id(*)(id, SEL))objc_msgSend)(sv, sel_registerName("documentView"));
}

static void fast_gui_Table_set_header_(struct Table *self, long long col, nomen_string title) {
	fast_ready();
	id cols = ((id(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("tableColumns"));
	long long n = ((long long(*)(id, SEL))objc_msgSend)(cols, sel_registerName("count"));
	if (col < 0 || (long long)col >= n) return;
	id column = ((id(*)(id, SEL, unsigned long long))objc_msgSend)(
		cols, sel_registerName("objectAtIndex:"), (unsigned long long)col);
	id header = ((id(*)(id, SEL))objc_msgSend)(column, sel_registerName("headerCell"));
	((void(*)(id, SEL, id))objc_msgSend)(
		header, sel_registerName("setStringValue:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Table_set_header(struct Table *self, long long col, char *title_ptr, long long title_len) { fast_gui_Table_set_header_(self, col, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Table_add_row(struct Table *self) {
	fast_ready();
	nomen_table_append_row();
	((void(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("reloadData"));
}

static void fast_gui_Table_set_cell_(struct Table *self, long long row, long long col, nomen_string text) {
	fast_ready();
	nomen_table_set_cell((long long)row, (long long)col, text.ptr);
	((void(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("reloadData"));
}

void fast_gui_Table_set_cell(struct Table *self, long long row, long long col, char *text_ptr, long long text_len) { fast_gui_Table_set_cell_(self, row, col, (nomen_string){ text_ptr, text_len }); }
void fast_gui_Table_remove_row(struct Table *self, long long index) {
	fast_ready();
	nomen_table_remove_row((long long)index);
	((void(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("reloadData"));
}

void fast_gui_Table_clear(struct Table *self) {
	fast_ready();
	nomen_table_clear();
	((void(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("reloadData"));
}

long long fast_gui_Table_row_count(void) {
	fast_ready();
	return (int)g_table_rows;
}

long long fast_gui_Table_col_count(void) {
	fast_ready();
	return (int)g_table_cols;
}

static nomen_string fast_gui_Table_cell_(long long row, long long col) {
	fast_ready();
	const char *text = "";
	if (row >= 0 && (long long)row < g_table_rows && col >= 0 && (long long)col < g_table_cols) {
		const char *v = g_table_cells[(long long)row * g_table_cols + (long long)col];
		if (v) text = v;
	}
	return (nomen_string){ strdup(text), (long long)strlen(text) };
}

void fast_gui_Table_cell(long long row, long long col, nomen_string *to) { *to = fast_gui_Table_cell_(row, col); }
long long fast_gui_Table_selected_row(struct Table *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)((id)self->table, sel_registerName("selectedRow"));
}

long long fast_gui_Table_take_select(struct Table *self) {
	fast_ready();
	extern long long nomen_select_take(unsigned long long);
	return (long long)nomen_select_take((unsigned long long)self->table);
}

void fast_gui_Table_select_row(struct Table *self, long long index) {
	fast_ready();
	id indexes = ((id(*)(id, SEL, unsigned long long))objc_msgSend)(
		(id)objc_getClass("NSIndexSet"), sel_registerName("indexSetWithIndex:"),
		index < 0 ? 0UL : (unsigned long long)index);
	((void(*)(id, SEL, id, BOOL))objc_msgSend)(
		(id)self->table, sel_registerName("selectRowIndexes:byExtendingSelection:"),
		indexes, 0);
}

void fast_gui_Table_set_hidden(struct Table *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Table_set_frame(struct Table *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_Table_destroy(struct Table *self) {
	fast_ready();
	nomen_table_clear();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
	self->table = 0;
}

void fast_gui_Tabs_init(struct Tabs *self, struct Window *window, long long count) {
	fast_ready();
	id tv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTabView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 300, 200));
	for (long long i = 0; i < (long long)count; i++) {
		id item = ((id(*)(id, SEL, id))objc_msgSend)(
			((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTabViewItem"), sel_registerName("alloc")),
			sel_registerName("initWithIdentifier:"), (id)0);
		id page = ((id(*)(id, SEL, CGRect))objc_msgSend)(
			((id(*)(id, SEL))objc_msgSend)(nomen_tab_page_class(), sel_registerName("alloc")),
			sel_registerName("initWithFrame:"),
			((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 0, 0));
		((void(*)(id, SEL, id))objc_msgSend)(
			item, sel_registerName("setLabel:"),
			((id(*)(id, SEL, const char*))objc_msgSend)(
				(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), ""));
		((void(*)(id, SEL, id))objc_msgSend)(item, sel_registerName("setView:"), page);
		((void(*)(id, SEL))objc_msgSend)(page, sel_registerName("release"));
		((void(*)(id, SEL, id))objc_msgSend)(tv, sel_registerName("addTabViewItem:"), item);
		((void(*)(id, SEL))objc_msgSend)(item, sel_registerName("release"));
	}
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), tv);
	((void(*)(id, SEL, id))objc_msgSend)(
		tv, sel_registerName("setDelegate:"), nomen_tab_delegate());
	self->handle = (uint64_t)tv;
}

static struct Window fast_gui_Tabs_content_window_(struct Tabs *self, long long index) {
	fast_ready();
	id item = ((id(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("tabViewItemAtIndex:"), (long long)index);
	id page = ((id(*)(id, SEL))objc_msgSend)(item, sel_registerName("view"));

	struct Window w;

	w.handle = (uint64_t)page;
	((id(*)(id, SEL))objc_msgSend)(page, sel_registerName("retain"));
	return w;
}

void fast_gui_Tabs_content_window(struct Tabs *self, long long index, struct Window *to) { *to = fast_gui_Tabs_content_window_(self, index); }
static void fast_gui_Tabs_set_label_(struct Tabs *self, long long index, nomen_string title) {
	fast_ready();
	id item = ((id(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("tabViewItemAtIndex:"), (long long)index);
	((void(*)(id, SEL, id))objc_msgSend)(
		item, sel_registerName("setLabel:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Tabs_set_label(struct Tabs *self, long long index, char *title_ptr, long long title_len) { fast_gui_Tabs_set_label_(self, index, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Tabs_set_selected(struct Tabs *self, long long index) {
	fast_ready();
	((void(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("selectTabViewItemAtIndex:"), (long long)index);
}

long long fast_gui_Tabs_selected_index(struct Tabs *self) {
	fast_ready();
	id item = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("selectedTabViewItem"));
	if (!item) return 0;
	return (int)((long long(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("indexOfTabViewItem:"), item);
}

long long fast_gui_Tabs_take_select(struct Tabs *self) {
	fast_ready();
	extern long long nomen_select_take(unsigned long long);
	return (long long)nomen_select_take((unsigned long long)self->handle);
}

long long fast_gui_Tabs_count(struct Tabs *self) {
	fast_ready();
	return (int)((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("numberOfTabViewItems"));
}

void fast_gui_Tabs_set_hidden(struct Tabs *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Tabs_set_frame(struct Tabs *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_Tabs_destroy(struct Tabs *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Text_init(struct Text *self, struct Window *window) {
	fast_ready();
	id label = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTextField"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(10, 10, 200, 30));
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		label, sel_registerName("setEditable:"), 0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		label, sel_registerName("setSelectable:"), 0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		label, sel_registerName("setBordered:"), 0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		label, sel_registerName("setDrawsBackground:"), 0);
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), label);
	self->handle = (uint64_t)label;
}

static void fast_gui_Text_set_text_(struct Text *self, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setStringValue:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_Text_set_text(struct Text *self, char *text_ptr, long long text_len) { fast_gui_Text_set_text_(self, (nomen_string){ text_ptr, text_len }); }
static nomen_string fast_gui_Text_get_text_(struct Text *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("stringValue"));
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_Text_get_text(struct Text *self, nomen_string *to) { *to = fast_gui_Text_get_text_(self); }
void fast_gui_Text_set_bold(struct Text *self, long long bold) {
	fast_ready();
	CGFloat size = ((CGFloat(*)(id, SEL))objc_msgSend)(
		(id)objc_getClass("NSFont"), sel_registerName("systemFontSize"));
	id font = ((id(*)(id, SEL, CGFloat))objc_msgSend)(
		(id)objc_getClass("NSFont"),
		sel_registerName(bold ? "boldSystemFontOfSize:" : "systemFontOfSize:"), size);
	((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("setFont:"), font);
}

void fast_gui_Text_set_frame(struct Text *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

void fast_gui_Text_destroy(struct Text *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_TextBox_init(struct TextBox *self, struct Window *window) {
	fast_ready();
	id field = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTextField"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 24));
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setEditable:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setSelectable:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setBordered:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setBezeled:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		field, sel_registerName("setDrawsBackground:"), 1);
	((void(*)(id, SEL, id))objc_msgSend)(
		field, sel_registerName("setStringValue:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), ""));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), field);

	nomen_control_arm_submits((unsigned long long)field);
	self->handle = (uint64_t)field;
}

void fast_gui_TextBox_set_frame(struct TextBox *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_TextBox_set_text_(struct TextBox *self, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setStringValue:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_TextBox_set_text(struct TextBox *self, char *text_ptr, long long text_len) { fast_gui_TextBox_set_text_(self, (nomen_string){ text_ptr, text_len }); }
static void fast_gui_TextBox_set_placeholder_(struct TextBox *self, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setPlaceholderString:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_TextBox_set_placeholder(struct TextBox *self, char *text_ptr, long long text_len) { fast_gui_TextBox_set_placeholder_(self, (nomen_string){ text_ptr, text_len }); }
static nomen_string fast_gui_TextBox_get_text_(struct TextBox *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("stringValue"));
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_TextBox_get_text(struct TextBox *self, nomen_string *to) { *to = fast_gui_TextBox_get_text_(self); }
long long fast_gui_TextBox_take_submit(struct TextBox *self) {
	fast_ready();
	extern long long nomen_submit_take(unsigned long long);
	return (long long)nomen_submit_take((unsigned long long)self->handle);
}

void fast_gui_TextBox_destroy(struct TextBox *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_TextView_init(struct TextView *self, struct Window *window) {
	fast_ready();
	id tv = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSTextView"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 200, 80));
	((void(*)(id, SEL, BOOL))objc_msgSend)(tv, sel_registerName("setEditable:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(tv, sel_registerName("setSelectable:"), 1);
	((void(*)(id, SEL, BOOL))objc_msgSend)(tv, sel_registerName("setRichText:"), 0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		tv, sel_registerName("setUsesFindBar:"), 1);
	// The NSTextView default is the small (12pt) system font; match the
	// 13pt standard control size every field control uses.
	((void(*)(id, SEL, id))objc_msgSend)(
		tv, sel_registerName("setFont:"),
		((id(*)(id, SEL, CGFloat))objc_msgSend)(
			(id)objc_getClass("NSFont"), sel_registerName("systemFontOfSize:"),
			((CGFloat(*)(id, SEL))objc_msgSend)(
				(id)objc_getClass("NSFont"), sel_registerName("systemFontSize"))));
	((void(*)(id, SEL, id))objc_msgSend)(
		tv, sel_registerName("setString:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), ""));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), tv);
	self->handle = (uint64_t)tv;
}

void fast_gui_TextView_set_frame(struct TextView *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_TextView_set_text_(struct TextView *self, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setString:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_TextView_set_text(struct TextView *self, char *text_ptr, long long text_len) { fast_gui_TextView_set_text_(self, (nomen_string){ text_ptr, text_len }); }
static void fast_gui_TextView_set_placeholder_(struct TextView *self, nomen_string text) {
	fast_ready();
	id value = ((id(*)(id, SEL, const char*))objc_msgSend)(
		(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr);
	id key = ((id(*)(id, SEL, const char*))objc_msgSend)(
		(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"),
		"placeholderString");
	((void(*)(id, SEL, id, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setValue:forKey:"), value, key);
}

void fast_gui_TextView_set_placeholder(struct TextView *self, char *text_ptr, long long text_len) { fast_gui_TextView_set_placeholder_(self, (nomen_string){ text_ptr, text_len }); }
static nomen_string fast_gui_TextView_get_text_(struct TextView *self) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("string"));
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_TextView_get_text(struct TextView *self, nomen_string *to) { *to = fast_gui_TextView_get_text_(self); }
void fast_gui_TextView_destroy(struct TextView *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

static void fast_gui_Toggle_init_(struct Toggle *self, struct Window *window, nomen_string title) {
	fast_ready();
	id btn = ((id(*)(id, SEL, CGRect))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSButton"), sel_registerName("alloc")),
		sel_registerName("initWithFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)(0, 0, 100, 32));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(
		btn, sel_registerName("setButtonType:"), 1); // NSPushOnPushOffButton = 1
	((void(*)(id, SEL, long long))objc_msgSend)(
		btn, sel_registerName("setState:"), 0);      // NSControlStateValueOff = 0
	((void(*)(id, SEL, id))objc_msgSend)(
		btn, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
	id contentView = ((id(*)(id, SEL))objc_msgSend)(
		(id)window->handle, sel_registerName("contentView"));
	((void(*)(id, SEL, id))objc_msgSend)(
		contentView, sel_registerName("addSubview:"), btn);
	self->handle = (uint64_t)btn;

	nomen_control_arm_clicks((unsigned long long)btn);
}

void fast_gui_Toggle_init(struct Toggle *self, struct Window *window, char *title_ptr, long long title_len) { fast_gui_Toggle_init_(self, window, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Toggle_set_frame(struct Toggle *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, CGRect))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height));
}

static void fast_gui_Toggle_set_title_(struct Toggle *self, nomen_string title) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Toggle_set_title(struct Toggle *self, char *title_ptr, long long title_len) { fast_gui_Toggle_set_title_(self, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Toggle_set_checked(struct Toggle *self, long long checked) {
	fast_ready();
	((void(*)(id, SEL, long long))objc_msgSend)(
		(id)self->handle, sel_registerName("setState:"),
		checked ? 1 : 0); // NSControlStateValueOn = 1, Off = 0
}

long long fast_gui_Toggle_is_checked(struct Toggle *self) {
	fast_ready();
	long long state = ((long long(*)(id, SEL))objc_msgSend)(
		(id)self->handle, sel_registerName("state"));
	return state == 1; // NSControlStateValueOn = 1
}

void fast_gui_Toggle_set_hidden(struct Toggle *self, long long hidden) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setHidden:"), hidden ? 1 : 0);
}

void fast_gui_Toggle_destroy(struct Toggle *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("removeFromSuperview"));
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_Toolbar_init(struct Toolbar *self, struct Window *window, long long count) {
	fast_ready();
	g_toolbar_count = (long long)count;
	id toolbar = ((id(*)(id, SEL, id))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSToolbar"), sel_registerName("alloc")),
		sel_registerName("initWithIdentifier:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), "main"));
	((void(*)(id, SEL, id))objc_msgSend)(toolbar, sel_registerName("setDelegate:"), nomen_toolbar_delegate_class());
	((void(*)(id, SEL, BOOL))objc_msgSend)(toolbar, sel_registerName("setAllowsUserCustomization:"), 0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(toolbar, sel_registerName("setAutosavesConfiguration:"), 0);
	((void(*)(id, SEL, id))objc_msgSend)((id)window->handle, sel_registerName("setToolbar:"), toolbar);
	self->handle = (uint64_t)toolbar;
}

static void fast_gui_Toolbar_set_label_(struct Toolbar *self, long long index, nomen_string label) {
	fast_ready();
	extern void nomen_toolbar_set_label(id toolbar, int idx, const char *text);
	nomen_toolbar_set_label((id)self->handle, index, label.ptr);
}

void fast_gui_Toolbar_set_label(struct Toolbar *self, long long index, char *label_ptr, long long label_len) { fast_gui_Toolbar_set_label_(self, index, (nomen_string){ label_ptr, label_len }); }
long long fast_gui_Toolbar_count(struct Toolbar *self) {
	fast_ready();
	id items = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("items"));
	return (int)((long long(*)(id, SEL))objc_msgSend)(items, sel_registerName("count"));
}

long long fast_gui_Toolbar_clicked_item(void) {
	fast_ready();
	extern long long nomen_toolbar_last_tag(void);
	return (int)nomen_toolbar_last_tag();
}

long long fast_gui_Toolbar_take_item_select(void) {
	fast_ready();
	extern unsigned char nomen_toolbar_take_select(void);
	return nomen_toolbar_take_select();
}

long long fast_gui_Toolbar_selected_item(void) {
	fast_ready();
	extern long long nomen_toolbar_selected_tag(void);
	return (int)nomen_toolbar_selected_tag();
}

void fast_gui_Toolbar_destroy(struct Toolbar *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

static void fast_gui_set_tooltip_(unsigned long long handle, nomen_string text) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)(
		(id)handle, sel_registerName("setToolTip:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), text.ptr));
}

void fast_gui_set_tooltip(unsigned long long handle, char *text_ptr, long long text_len) { fast_gui_set_tooltip_(handle, (nomen_string){ text_ptr, text_len }); }
static nomen_string fast_gui_get_tooltip_(unsigned long long handle) {
	fast_ready();
	id str = ((id(*)(id, SEL))objc_msgSend)(
		(id)handle, sel_registerName("toolTip"));
	if (!str) return (nomen_string){ strdup(""), 0 };
	const char *cstr = ((const char*(*)(id, SEL))objc_msgSend)(
		str, sel_registerName("UTF8String"));
	return (nomen_string){ strdup(cstr), (long long)strlen(cstr) };
}

void fast_gui_get_tooltip(unsigned long long handle, nomen_string *to) { *to = fast_gui_get_tooltip_(handle); }
static void fast_gui_Window_init_(struct Window *self, nomen_string title, long long width, long long height) {
	fast_ready();
	// Set up NSApplication first
	id app = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
	((void(*)(id, SEL, long long))objc_msgSend)(app, sel_registerName("setActivationPolicy:"), 0);
	((void(*)(id, SEL, BOOL))objc_msgSend)(app, sel_registerName("activateIgnoringOtherApps:"), 1);
	// Install AppKit's default Apple Event handlers (Dock Quit and the
	// rest): without finishLaunching there is no handler for the quit
	// event, so Dock Quit is silently ignored (-1708). Once per process.
	static BOOL nomen_finished_launching = 0;
	if (!nomen_finished_launching) {
		((void(*)(id, SEL))objc_msgSend)(app, sel_registerName("finishLaunching"));
		nomen_finished_launching = 1;
	}
	((void(*)(id, SEL))objc_msgSend)(app, sel_registerName("finishLaunching"));
	// Create window
	unsigned long long style = 1 | 2 | 4 | 8;
	id win = ((id(*)(id, SEL, double, double, double, double, unsigned long long, unsigned long long, BOOL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSWindow"), sel_registerName("alloc")),
		sel_registerName("initWithContentRect:styleMask:backing:defer:"),
		0.0, 0.0, (double)width, (double)height,
		style, 2, 0);
	((id(*)(id, SEL, id))objc_msgSend)(
		win, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
	((void(*)(id, SEL, double, double))objc_msgSend)(
		win, sel_registerName("setFrameTopLeftPoint:"), 100.0, 100.0);
	((void(*)(id, SEL, id))objc_msgSend)(win, sel_registerName("makeKeyAndOrderFront:"), (id)0);
	// Survive close: on macOS the app outlives its last window and a
	// Dock click reopens it, so a closed window's handle must stay
	// valid (the default releases the NSWindow on close).
	((void(*)(id, SEL, BOOL))objc_msgSend)(win, sel_registerName("setReleasedWhenClosed:"), 0);
	// The content view must resize with the window and autoresize its
	// subviews so each control's autoresizingMask takes effect during a
	// live resize (AppKit's blocking drag loop bypasses our event loop).
	id cv = ((id(*)(id, SEL))objc_msgSend)(win, sel_registerName("contentView"));
	((void(*)(id, SEL, unsigned long long))objc_msgSend)(cv, sel_registerName("setAutoresizingMask:"), 18UL);
	((void(*)(id, SEL, BOOL))objc_msgSend)(cv, sel_registerName("setAutoresizesSubviews:"), 1);
	self->handle = (uint64_t)win;
}

void fast_gui_Window_init(struct Window *self, char *title_ptr, long long title_len, long long width, long long height) { fast_gui_Window_init_(self, (nomen_string){ title_ptr, title_len }, width, height); }
void fast_gui_Window_show(struct Window *self) {
	fast_ready();
	((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("makeKeyAndOrderFront:"), 0);
}

static void fast_gui_Window_set_title_(struct Window *self, nomen_string title) {
	fast_ready();
	((id(*)(id, SEL, id))objc_msgSend)(
		(id)self->handle, sel_registerName("setTitle:"),
		((id(*)(id, SEL, const char*))objc_msgSend)(
			(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), title.ptr));
}

void fast_gui_Window_set_title(struct Window *self, char *title_ptr, long long title_len) { fast_gui_Window_set_title_(self, (nomen_string){ title_ptr, title_len }); }
void fast_gui_Window_run(void) {
	fast_ready();
	((void(*)(id, SEL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication")), sel_registerName("run"));
}

long long fast_gui_Window_process_events(void) {
	fast_ready();
	// A manual event loop has no autorelease pool of its own: AppKit
	// autoreleases objects on every pump (events, strings, cell caches)
	// and without a pool they accumulate for the process lifetime — the
	// loop leaked tens of MB per second and a busy window eventually
	// died. One pool per pump; the returned had_click is a plain int.
	id pool = ((id(*)(id, SEL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSAutoreleasePool"), sel_registerName("alloc")),
		sel_registerName("init"));
	id app = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
	id distant_past = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSDate"), sel_registerName("distantPast"));
	id default_mode = ((id(*)(id, SEL, const char*))objc_msgSend)(
		(id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), "kCFRunLoopDefaultMode");
	int had_click = 0;
	// This pump's mouse record: zeroed first, so a quiet pump expires
	// the previous frame's edge — the getters and drains read these,
	// and 0 means "no mouse-down / no scroll this frame".
	nomen_last_click_button = 0;
	nomen_last_click_count = 0;
	nomen_last_click_modifiers = 0;
	nomen_scroll_dx_acc = 0.0;
	nomen_scroll_dy_acc = 0.0;
	nomen_last_key_code = -1;
	nomen_last_key_modifiers = 0;
	nomen_last_key_repeat = 0;
	nomen_last_key_up_code = -1;
	nomen_last_mouse_move_x = -1;
	nomen_last_mouse_move_y = -1;
	(free)(nomen_last_key_text);
	nomen_last_key_text = NULL;
	(free)(nomen_last_key_base);
	nomen_last_key_base = NULL;
	// A waiting pump (Window.wait_for_events) blocks for its first event:
	// input, a watched fd's wake, Window.wake(), or the time limit.
	id until = distant_past;
	if (nomen_wait_mode) {
		nomen_fd_rearm();
		until = nomen_wait_ms < 0
			? [NSDate distantFuture]
			: [NSDate dateWithTimeIntervalSinceNow:(double)nomen_wait_ms / 1000.0];
	}
	while (1) {
		id event = ((id(*)(id, SEL, unsigned long long, id, id, BOOL))objc_msgSend)(
			app, sel_registerName("nextEventMatchingMask:untilDate:inMode:dequeue:"),
			0xFFFFFFFFFFFFFFFFULL, // NSEventMaskAny
			until,                 // untilDate — distantPast returns at once if no events
			default_mode,          // inMode
			1);                    // dequeue
		if (!event) break;
		until = distant_past;
		((void(*)(id, SEL, id))objc_msgSend)(app, sel_registerName("sendEvent:"), event);
		long long type = ((long long(*)(id, SEL))objc_msgSend)(event, sel_registerName("type"));
		// A mouse-down (left = 1, right = 3, other/middle/extra = 25):
		// record where it landed and which button. locationInWindow is
		// in the event's own window's coordinates (bottom-left origin);
		// flip y against that window's content height to match the
		// layout's top-left origin. buttonNumber is 0-based (0 left, 1
		// right, 2 middle, 3+ extras) — stored 1-based to match
		// FrameEvents.click's 1 = left / 2 = right contract. clickCount
		// gives double/triple clicks; modifierFlags are masked to the
		// device-independent bits.
		if (type == 1 || type == 3 || type == 25) {
			id evwin = ((id(*)(id, SEL))objc_msgSend)(event, sel_registerName("window"));
			id cv = ((id(*)(id, SEL))objc_msgSend)(evwin, sel_registerName("contentView"));
			CGRect frame = ((CGRect(*)(id, SEL))objc_msgSend)(cv, sel_registerName("frame"));
			CGPoint loc = ((CGPoint(*)(id, SEL))objc_msgSend)(event, sel_registerName("locationInWindow"));
			nomen_last_click_x = (int)loc.x;
			nomen_last_click_y = (int)(frame.size.height - loc.y);
			nomen_last_click_button = (int)(((long long(*)(id, SEL))objc_msgSend)(event, sel_registerName("buttonNumber"))) + 1;
			nomen_last_click_count = (int)((unsigned long long(*)(id, SEL))objc_msgSend)(event, sel_registerName("clickCount"));
			nomen_last_click_modifiers = (int)(((unsigned long long(*)(id, SEL))objc_msgSend)(event, sel_registerName("modifierFlags")) & 0xFFFF0000ULL);
		}
		// A scroll-wheel event (NSEventTypeScrollWheel = 22): accumulate
		// the deltas for this frame. AppKit deltaY is positive scrolling
		// up/away from the user; deltaX is positive scrolling right.
		if (type == 22) {
			nomen_scroll_dy_acc += ((double(*)(id, SEL))objc_msgSend)(event, sel_registerName("deltaY"));
			nomen_scroll_dx_acc += ((double(*)(id, SEL))objc_msgSend)(event, sel_registerName("deltaX"));
		}
		// A key-down (NSEventTypeKeyDown = 10): record the hardware
		// keycode (Space = 49, Return = 36, Delete = 51, Esc = 53,
		// arrows = 123–126, letters a…z = 0–25), the modifiers, and
		// whether this is an auto-repeat (a held key — filter it for
		// first-press-only shortcuts).
		if (type == 10) {
			nomen_last_key_code = (int)((unsigned long long(*)(id, SEL))objc_msgSend)(event, sel_registerName("keyCode"));
			nomen_last_key_modifiers = (int)(((unsigned long long(*)(id, SEL))objc_msgSend)(event, sel_registerName("modifierFlags")) & 0xFFFF0000ULL);
			nomen_last_key_repeat = ((BOOL(*)(id, SEL))objc_msgSend)(event, sel_registerName("isARepeat")) ? 1 : 0;
			(free)(nomen_last_key_text);
			(free)(nomen_last_key_base);
			const char *chars = [[(NSEvent *)event characters] UTF8String];
			const char *base = [[(NSEvent *)event charactersIgnoringModifiers] UTF8String];
			nomen_last_key_text = (strdup)(chars ? chars : "");
			nomen_last_key_base = (strdup)(base ? base : "");
		}
		// A key-up (NSEventTypeKeyUp = 11): press-and-hold handling.
		if (type == 11) {
			nomen_last_key_up_code = (int)((unsigned long long(*)(id, SEL))objc_msgSend)(event, sel_registerName("keyCode"));
		}
		// A pointer move (NSMouseMoved = 5; the dragged variants 6/7/26
		// while a button is held): record where the pointer is now.
		if (type == 5 || type == 6 || type == 7 || type == 26) {
			id evwin = ((id(*)(id, SEL))objc_msgSend)(event, sel_registerName("window"));
			id cv = ((id(*)(id, SEL))objc_msgSend)(evwin, sel_registerName("contentView"));
			CGRect frame = ((CGRect(*)(id, SEL))objc_msgSend)(cv, sel_registerName("frame"));
			CGPoint loc = ((CGPoint(*)(id, SEL))objc_msgSend)(event, sel_registerName("locationInWindow"));
			nomen_last_mouse_move_x = (int)loc.x;
			nomen_last_mouse_move_y = (int)(frame.size.height - loc.y);
		}
		if (type == 1) had_click = 1; // NSLeftMouseDown = 1
		if (type == 3) had_click = 2; // NSRightMouseDown = 3 (reported as 2)
	}
	// Process run loop sources (Apple Events, timers) so that dock Quit
	// and other system interactions work without NSApplication.run().
	CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0, 1);
	// Frame time: the interval since the previous pump (0 on the first).
	double now = CFAbsoluteTimeGetCurrent();
	if (nomen_last_pump_time != 0.0) {
		nomen_last_dt_ms = (now - nomen_last_pump_time) * 1000.0;
	}
	nomen_last_pump_time = now;
	int result = had_click;
	// Stamp the kind for the drains (Container.take_right_click reads
	// it in the handle_events pass that follows this pump).
	nomen_last_click_kind = had_click;
	((void(*)(id, SEL))objc_msgSend)(pool, sel_registerName("drain"));
	return result;
}

long long fast_gui_Window_is_visible(struct Window *self) {
	fast_ready();
	BOOL vis = ((BOOL(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("isVisible"));
	return vis;
}

long long fast_gui_Window_click_x(void) {
	fast_ready();
	return nomen_last_click_x;
}

long long fast_gui_Window_click_y(void) {
	fast_ready();
	return nomen_last_click_y;
}

long long fast_gui_Window_mouse_button(void) {
	fast_ready();
	return nomen_last_click_button;
}

long long fast_gui_Window_mouse_click_count(void) {
	fast_ready();
	return nomen_last_click_count;
}

long long fast_gui_Window_mouse_modifiers(void) {
	fast_ready();
	return nomen_last_click_modifiers;
}

long long fast_gui_Window_scroll_dx(void) {
	fast_ready();
	return (int)nomen_scroll_dx_acc;
}

long long fast_gui_Window_scroll_dy(void) {
	fast_ready();
	return (int)nomen_scroll_dy_acc;
}

long long fast_gui_Window_key_code(void) {
	fast_ready();
	return nomen_last_key_code;
}

long long fast_gui_Window_key_modifiers(void) {
	fast_ready();
	return nomen_last_key_modifiers;
}

long long fast_gui_Window_key_repeat(void) {
	fast_ready();
	return nomen_last_key_repeat != 0;
}

long long fast_gui_Window_key_up_code(void) {
	fast_ready();
	return nomen_last_key_up_code;
}

long long fast_gui_Window_mouse_x(void) {
	fast_ready();
	return nomen_last_mouse_move_x;
}

long long fast_gui_Window_mouse_y(void) {
	fast_ready();
	return nomen_last_mouse_move_y;
}

long long fast_gui_Window_dt(void) {
	fast_ready();
	return (int)nomen_last_dt_ms;
}

void fast_gui_Window_stamp_resize(long long on, long long w, long long h) {
	fast_ready();
	extern int nomen_last_resized;
	extern int nomen_last_resize_w;
	extern int nomen_last_resize_h;
	nomen_last_resized = on ? 1 : 0;
	if (on) {
		nomen_last_resize_w = w;
		nomen_last_resize_h = h;
	}
}

long long fast_gui_Window_resize_width(void) {
	fast_ready();
	return nomen_last_resize_w;
}

long long fast_gui_Window_resize_height(void) {
	fast_ready();
	return nomen_last_resize_h;
}

long long fast_gui_Window_close_pending(void) {
	fast_ready();
	extern int nomen_close_pending;
	return nomen_close_pending != 0;
}

void fast_gui_Window_clear_close_pending(void) {
	fast_ready();
	extern int nomen_close_pending;
	nomen_close_pending = 0;
}

long long fast_gui_Window_quit_requested(void) {
	fast_ready();
	extern int nomen_app_quit;
	return nomen_app_quit != 0;
}

void fast_gui_Window_set_quit_flag(void) {
	fast_ready();
	extern int nomen_app_quit;
	nomen_app_quit = 1;
}

long long fast_gui_Window_reopen_flag(void) {
	fast_ready();
	extern int nomen_app_reopen;
	return nomen_app_reopen != 0;
}

long long fast_gui_Window_quit_flag(void) {
	fast_ready();
	extern int nomen_app_quit;
	return nomen_app_quit != 0;
}

long long fast_gui_Window_content_width(struct Window *self) {
	fast_ready();
	id cv = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("contentView"));
	CGRect frame = ((CGRect(*)(id, SEL))objc_msgSend)(cv, sel_registerName("frame"));
	return (int)frame.size.width;
}

long long fast_gui_Window_content_height(struct Window *self) {
	fast_ready();
	id cv = ((id(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("contentView"));
	CGRect frame = ((CGRect(*)(id, SEL))objc_msgSend)(cv, sel_registerName("frame"));
	return (int)frame.size.height;
}

void fast_gui_Window_set_size(struct Window *self, long long width, long long height) {
	fast_ready();
	((void(*)(id, SEL, double, double))objc_msgSend)(
		(id)self->handle, sel_registerName("setContentSize:"), (double)width, (double)height);
}

void fast_gui_Window_set_content(struct Window *self, struct Container *grid) {
	fast_ready();
	extern void nomen_set_resize_target(void *, void *);
	nomen_run_root_grid = (void *)grid;
	nomen_run_root_win = (void *)self;
	nomen_set_resize_target((void *)grid, (void *)self);
}

void fast_gui_Window_relayout(struct Window *self, long long first) {
	fast_ready();

	extern void nomen_scroll_relayout_all(void *, long long);
	extern void nomen_pane_relayout_all(void);
	if (nomen_run_root_grid) {
		nomen_layout_thunk((struct Container *)nomen_run_root_grid, (struct Window *)self);
	}
	nomen_scroll_relayout_all((void *)self, first);
	nomen_pane_relayout_all();
}

void fast_gui_Window_arm_mouse_moves(struct Window *self) {
	fast_ready();
	((void(*)(id, SEL, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setAcceptsMouseMovedEvents:"), 1);
}

static void fast_gui_Window_set_icon_(nomen_string png) {
	fast_ready();
	#include <math.h>
	id data = ((id(*)(id, SEL, const void*, unsigned long long))objc_msgSend)(
		(id)objc_getClass("NSData"), sel_registerName("dataWithBytes:length:"),
		(const void *)png.ptr, (unsigned long long)png.len);
	id source = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSImage"), sel_registerName("alloc"));
	source = ((id(*)(id, SEL, id))objc_msgSend)(source, sel_registerName("initWithData:"), data);
	if (!source) return;

	const double canvas = 1024.0;
	const double body = 824.0;
	const double inset = (canvas - body) / 2.0;
	id image = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSImage"), sel_registerName("alloc"));
	image = ((id(*)(id, SEL, NSSize))objc_msgSend)(image, sel_registerName("initWithSize:"), NSMakeSize(canvas, canvas));
	((void(*)(id, SEL))objc_msgSend)(image, sel_registerName("lockFocus"));
	((void(*)(id, SEL))objc_msgSend)(
		((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSColor"), sel_registerName("clearColor")),
		sel_registerName("set"));
	NSRectFill(NSMakeRect(0.0, 0.0, canvas, canvas));

	// Squircle: a superellipse (n = 5) matching Apple's continuous
	// corners, fitted to the 824px body.
	id clip = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSBezierPath"), sel_registerName("bezierPath"));
	for (int step = 0; step < 240; step++) {
		const double angle = ((double)step / 240.0) * 6.283185307179586;
		const double cos_angle = cos(angle);
		const double sin_angle = sin(angle);
		const double x = canvas / 2.0 + (body / 2.0) * (cos_angle < 0.0 ? -pow(-cos_angle, 0.4) : pow(cos_angle, 0.4));
		const double y = canvas / 2.0 + (body / 2.0) * (sin_angle < 0.0 ? -pow(-sin_angle, 0.4) : pow(sin_angle, 0.4));
		if (step == 0) {
			((void(*)(id, SEL, NSPoint))objc_msgSend)(clip, sel_registerName("moveToPoint:"), NSMakePoint(x, y));
		} else {
			((void(*)(id, SEL, NSPoint))objc_msgSend)(clip, sel_registerName("lineToPoint:"), NSMakePoint(x, y));
		}
	}
	((void(*)(id, SEL))objc_msgSend)(clip, sel_registerName("closePath"));
	((void(*)(id, SEL))objc_msgSend)(clip, sel_registerName("addClip"));

	// Aspect-fit the source art inside the body (square icons fill it).
	const NSSize source_size = ((NSSize(*)(id, SEL))objc_msgSend)(source, sel_registerName("size"));
	const double longest = source_size.width > source_size.height ? source_size.width : source_size.height;
	const double scale = longest > 0.0 ? body / longest : 1.0;
	const double width = source_size.width * scale;
	const double height = source_size.height * scale;
	((void(*)(id, SEL, NSRect))objc_msgSend)(
		source, sel_registerName("drawInRect:"),
		NSMakeRect(inset + (body - width) / 2.0, inset + (body - height) / 2.0, width, height));
	((void(*)(id, SEL))objc_msgSend)(image, sel_registerName("unlockFocus"));

	id nsapp = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
	((void(*)(id, SEL, id))objc_msgSend)(nsapp, sel_registerName("setApplicationIconImage:"), image);
}

void fast_gui_Window_set_icon(char *png_ptr, long long png_len) { fast_gui_Window_set_icon_((nomen_string){ png_ptr, png_len }); }
void fast_gui_Window_close(struct Window *self) {
	fast_ready();
	extern int nomen_close_forced;
	nomen_close_forced = 1;
	((void(*)(id, SEL, id))objc_msgSend)((id)self->handle, sel_registerName("performClose:"), (id)0);
	nomen_close_forced = 0;
}

static nomen_string fast_gui_Window_key_text_(void) {
	fast_ready();
	const char *p = nomen_last_key_text ? nomen_last_key_text : "";
	return (nomen_string){ strdup(p), (long)strlen(p) };
}

void fast_gui_Window_key_text(nomen_string *to) { *to = fast_gui_Window_key_text_(); }
static nomen_string fast_gui_Window_key_base_text_(void) {
	fast_ready();
	const char *p = nomen_last_key_base ? nomen_last_key_base : "";
	return (nomen_string){ strdup(p), (long)strlen(p) };
}

void fast_gui_Window_key_base_text(nomen_string *to) { *to = fast_gui_Window_key_base_text_(); }
void fast_gui_Window_wait_for_events(long long max_ms) {
	fast_ready();
	nomen_wait_mode = 1;
	nomen_wait_ms = max_ms;
}

void fast_gui_Window_run_continuously(void) {
	fast_ready();
	nomen_wait_mode = 0;
}

void fast_gui_Window_watch_fd(long long fd) {
	fast_ready();
	nomen_fd_watch((int)fd);
}

void fast_gui_Window_unwatch_fd(long long fd) {
	fast_ready();
	nomen_fd_unwatch((int)fd);
}

void fast_gui_Window_wake(void) {
	fast_ready();
	nomen_post_wake();
}

static long long fast_gui_Window_open_url_(nomen_string url) {
	fast_ready();
	@autoreleasepool {
		NSString *s = [[[NSString alloc] initWithBytes:url.ptr length:(NSUInteger)url.len
			encoding:NSUTF8StringEncoding] autorelease];
		NSURL *u = s ? [NSURL URLWithString:s] : nil;
		if (!u) return false;
		return [[NSWorkspace sharedWorkspace] openURL:u] ? true : false;
	}
}

long long fast_gui_Window_open_url(char *url_ptr, long long url_len) { return fast_gui_Window_open_url_((nomen_string){ url_ptr, url_len }); }
void fast_gui_Window_set_frame(struct Window *self, long long x, long long y, long long width, long long height) {
	fast_ready();
	// NSWindow has no plain `setFrame:` (that is NSView's) — the window
	// API takes the display flag.
	((void(*)(id, SEL, CGRect, BOOL))objc_msgSend)(
		(id)self->handle, sel_registerName("setFrame:display:"),
		((CGRect(*)(double, double, double, double))CGRectMake)((double)x, (double)y, (double)width, (double)height),
		1);
}

void fast_gui_Window_destroy(struct Window *self) {
	fast_ready();
	if (self->handle) {
		((void(*)(id, SEL))objc_msgSend)((id)self->handle, sel_registerName("release"));
		self->handle = 0;
	}
}

void fast_gui_nomen_window_focus_poll(unsigned long long window) {
	fast_ready();
	void *win = (void *)window;
	id fr = nomen_focus_responder(win);
	if (nomen_focus_window != win) {
		nomen_focus_window = win;
		nomen_focus_cur = (unsigned long long)(void *)fr;
		nomen_focus_prev = nomen_focus_cur;
	} else {
		nomen_focus_prev = nomen_focus_cur;
		nomen_focus_cur = (unsigned long long)(void *)fr;
	}
}

void nomen_window_focus_poll(unsigned long long window) { fast_gui_nomen_window_focus_poll(window); }
long long fast_gui_nomen_window_had_right_click(void) {
	fast_ready();
	extern int nomen_last_click_kind;
	return nomen_last_click_kind == 2;
}

long long nomen_window_had_right_click(void) { return fast_gui_nomen_window_had_right_click(); }
long long fast_gui_nomen_control_take_focus(unsigned long long handle) {
	fast_ready();
	int known = nomen_focus_window != 0;
	id fr = known ? nomen_focus_responder(nomen_focus_window) : 0;
	int gained =
		known && ((unsigned long long)(void *)fr == handle) && (nomen_focus_prev != handle);
	return gained;
}

long long nomen_control_take_focus(unsigned long long handle) { return fast_gui_nomen_control_take_focus(handle); }
long long fast_gui_nomen_control_take_blur(unsigned long long handle) {
	fast_ready();
	int known = nomen_focus_window != 0;
	id fr = known ? nomen_focus_responder(nomen_focus_window) : 0;
	int lost =
		known && (nomen_focus_prev == handle) && ((unsigned long long)(void *)fr != handle);
	return lost;
}

long long nomen_control_take_blur(unsigned long long handle) { return fast_gui_nomen_control_take_blur(handle); }
long long fast_gui_nomen_control_take_input(unsigned long long handle) {
	fast_ready();
	struct nomen_input_seen *e = 0;
	for (int i = 0; i < nomen_input_seen_count; i++) {
		if (nomen_input_seen[i].handle == (void *)handle) {
			e = &nomen_input_seen[i];
			break;
		}
	}
	if (!e && nomen_input_seen_count < 32) {
		e = &nomen_input_seen[nomen_input_seen_count++];
		e->handle = (void *)handle;
		e->last = 0;
	}
	if (!e) return 0;
	// stringValue returns the live text (the field editor writes through to
	// it while typing); UTF8String goes through the returned NSString.
	id s = ((id(*)(id, SEL))objc_msgSend)((id)handle, sel_registerName("stringValue"));
	const char *cur = ((const char *(*)(id, SEL))objc_msgSend)(s, sel_registerName("UTF8String"));
	// First sight of a handle: record the baseline silently — no edge.
	if (!e->last) {
		e->last = (strdup)(cur);
		return 0;
	}
	int changed = strcmp(e->last, cur) != 0;
	if (changed) {
		(free)(e->last);
		e->last = (strdup)(cur);
	}
	return changed;
}

long long nomen_control_take_input(unsigned long long handle) { return fast_gui_nomen_control_take_input(handle); }
void fast_gui_nomen_window_clicks_init(unsigned long long handle) {
	fast_ready();
	nomen_window_click_arm(handle);
}

void nomen_window_clicks_init(unsigned long long handle) { fast_gui_nomen_window_clicks_init(handle); }
