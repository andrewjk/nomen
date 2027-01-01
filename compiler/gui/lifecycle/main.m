void test_poke_close(unsigned long long win_handle) {
				((void(*)(id, SEL, id))objc_msgSend)((id)win_handle, sel_registerName("performClose:"), (id)0);
			}
void test_poke_resize(unsigned long long win_handle) {
				((void(*)(id, SEL, CGRect, BOOL))objc_msgSend)(
					(id)win_handle, sel_registerName("setFrame:display:"),
					((CGRect(*)(double, double, double, double))CGRectMake)(0.0, 0.0, 300.0, 200.0), 1);
			}
