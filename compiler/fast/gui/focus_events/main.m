void test_focus_a_now(unsigned long long win_handle, unsigned long long self_field_a_handle) {
				((id(*)(id, SEL, id))objc_msgSend)(
					(id)win_handle, sel_registerName("makeFirstResponder:"),
					(id)self_field_a_handle);
			}
void test_focus_b_now(unsigned long long win_handle, unsigned long long self_field_b_handle) {
				((id(*)(id, SEL, id))objc_msgSend)(
					(id)win_handle, sel_registerName("makeFirstResponder:"),
					(id)self_field_b_handle);
			}
