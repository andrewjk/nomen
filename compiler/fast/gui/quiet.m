// Linked into every GUI test program (check_output.ts), never into real ones:
// its windows open without a Dock icon and without taking the keyboard focus.
// A program that joins the Dock and comes to the front makes macOS wake every
// background service, and the suite starts dozens of them at once.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>

static BOOL (*set_policy)(id, SEL, NSApplicationActivationPolicy);

static BOOL quiet_set_policy(id app, SEL sel, NSApplicationActivationPolicy policy) {
	if (policy == NSApplicationActivationPolicyRegular) policy = NSApplicationActivationPolicyAccessory;
	return set_policy(app, sel, policy);
}

static void quiet_activate(id app, SEL sel, BOOL ignoring) {}

__attribute__((constructor)) static void nomen_gui_quiet(void) {
	Class app = objc_getClass("NSApplication");
	set_policy = (BOOL (*)(id, SEL, NSApplicationActivationPolicy))method_setImplementation(
		class_getInstanceMethod(app, @selector(setActivationPolicy:)), (IMP)quiet_set_policy);
	method_setImplementation(class_getInstanceMethod(app, @selector(activateIgnoringOtherApps:)),
							 (IMP)quiet_activate);
}
