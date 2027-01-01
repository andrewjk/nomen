// Loops over the parts of a BigInt, as C functions: x0 is the BigInt itself, and gets the result.

// add_n3(self, to, a, b, n): to = a + b, gives the carry
_add_n3:
	adds xzr, xzr, xzr
	and x5, x4, #3
	lsr x4, x4, #2
	cbz x5, 2f
1:	ldr x6, [x2], #8
	ldr x7, [x3], #8
	adcs x6, x6, x7
	str x6, [x1], #8
	sub x5, x5, #1
	cbnz x5, 1b
2:	cbz x4, 4f
3:	ldp x6, x7, [x2], #32
	ldp x8, x9, [x2, #-16]
	ldp x10, x11, [x3], #32
	ldp x12, x13, [x3, #-16]
	adcs x6, x6, x10
	adcs x7, x7, x11
	adcs x8, x8, x12
	adcs x9, x9, x13
	stp x6, x7, [x1], #32
	stp x8, x9, [x1, #-16]
	sub x4, x4, #1
	cbnz x4, 3b
4:	adc x0, xzr, xzr
	.space 4, 0xFF

// sub_n3(self, to, a, b, n): to = a - b, gives the borrow
_sub_n3:
	subs xzr, xzr, xzr
	and x5, x4, #3
	lsr x4, x4, #2
	cbz x5, 2f
1:	ldr x6, [x2], #8
	ldr x7, [x3], #8
	sbcs x6, x6, x7
	str x6, [x1], #8
	sub x5, x5, #1
	cbnz x5, 1b
2:	cbz x4, 4f
3:	ldp x6, x7, [x2], #32
	ldp x8, x9, [x2, #-16]
	ldp x10, x11, [x3], #32
	ldp x12, x13, [x3, #-16]
	sbcs x6, x6, x10
	sbcs x7, x7, x11
	sbcs x8, x8, x12
	sbcs x9, x9, x13
	stp x6, x7, [x1], #32
	stp x8, x9, [x1, #-16]
	sub x4, x4, #1
	cbnz x4, 3b
4:	cset x0, lo
	.space 4, 0xFF

// mul_1(self, to, from, n, m): to = from * m, gives the top part
_mul_1:
	adds x0, xzr, xzr
	and x5, x3, #3
	lsr x3, x3, #2
	cbz x5, 2f
1:	ldr x6, [x2], #8
	mul x7, x6, x4
	umulh x6, x6, x4
	adcs x7, x7, x0
	mov x0, x6
	str x7, [x1], #8
	sub x5, x5, #1
	cbnz x5, 1b
2:	cbz x3, 4f
3:	ldp x5, x6, [x2], #32
	ldp x7, x8, [x2, #-16]
	mul x9, x5, x4
	umulh x5, x5, x4
	mul x10, x6, x4
	umulh x6, x6, x4
	mul x11, x7, x4
	umulh x7, x7, x4
	mul x12, x8, x4
	umulh x8, x8, x4
	adcs x9, x9, x0
	adcs x10, x10, x5
	adcs x11, x11, x6
	adcs x12, x12, x7
	mov x0, x8
	stp x9, x10, [x1], #32
	stp x11, x12, [x1, #-16]
	sub x3, x3, #1
	cbnz x3, 3b
4:	adc x0, x0, xzr
	.space 4, 0xFF

// addmul_row(self, to, from, n, m): to += from * m, gives the top part
_addmul_row:
	mov x0, #0
	and x5, x3, #3
	lsr x3, x3, #2
	cbz x5, 2f
1:	ldr x6, [x2], #8
	ldr x8, [x1]
	mul x7, x6, x4
	umulh x6, x6, x4
	adds x7, x7, x0
	adc x6, x6, xzr
	adds x8, x8, x7
	adc x0, x6, xzr
	str x8, [x1], #8
	sub x5, x5, #1
	cbnz x5, 1b
2:	cbz x3, 4f
3:	ldp x5, x6, [x2], #32
	ldp x7, x8, [x2, #-16]
	mul x9, x5, x4
	umulh x5, x5, x4
	mul x10, x6, x4
	umulh x6, x6, x4
	mul x11, x7, x4
	umulh x7, x7, x4
	mul x12, x8, x4
	umulh x8, x8, x4
	adds x9, x9, x0
	adcs x10, x10, x5
	adcs x11, x11, x6
	adcs x12, x12, x7
	adc x0, x8, xzr
	ldp x13, x14, [x1]
	ldp x16, x17, [x1, #16]
	adds x9, x9, x13
	adcs x10, x10, x14
	adcs x11, x11, x16
	adcs x12, x12, x17
	adc x0, x0, xzr
	stp x9, x10, [x1], #32
	stp x11, x12, [x1, #-16]
	sub x3, x3, #1
	cbnz x3, 3b
4:
	.space 4, 0xFF

// submul_row(self, to, from, n, m): to -= from * m, gives the borrow
_submul_row:
	mov x0, #0
	and x5, x3, #3
	lsr x3, x3, #2
	cbz x5, 2f
1:	ldr x6, [x2], #8
	ldr x8, [x1]
	mul x7, x6, x4
	umulh x6, x6, x4
	adds x7, x7, x0
	adc x6, x6, xzr
	subs x8, x8, x7
	cinc x0, x6, lo
	str x8, [x1], #8
	sub x5, x5, #1
	cbnz x5, 1b
2:	cbz x3, 4f
3:	ldp x5, x6, [x2], #32
	ldp x7, x8, [x2, #-16]
	mul x9, x5, x4
	umulh x5, x5, x4
	mul x10, x6, x4
	umulh x6, x6, x4
	mul x11, x7, x4
	umulh x7, x7, x4
	mul x12, x8, x4
	umulh x8, x8, x4
	adds x9, x9, x0
	adcs x10, x10, x5
	adcs x11, x11, x6
	adcs x12, x12, x7
	adc x0, x8, xzr
	ldp x13, x14, [x1]
	ldp x16, x17, [x1, #16]
	subs x9, x13, x9
	sbcs x10, x14, x10
	sbcs x11, x16, x11
	sbcs x12, x17, x12
	cinc x0, x0, lo
	stp x9, x10, [x1], #32
	stp x11, x12, [x1, #-16]
	sub x3, x3, #1
	cbnz x3, 3b
4:
	.space 4, 0xFF
