# Memory Management

Every value in Nomen has one owner, and is freed when that owner ends. The compiler works out where that is, so a program has no garbage collector and no reference counts, and you don't free anything yourself. What would use a value after it's gone is a compile error.

This document explains the rules with examples. [SPEC.md](../SPEC.md) has each of them in full.

## Who Owns What

| Type                                                     | Where it is                                | `b = a`                                       |
| -------------------------------------------------------- | ------------------------------------------ | --------------------------------------------- |
| Numbers, `bool`, `char`, enums without owned data        | In the variable                            | Copies                                        |
| `struct`, tuples of the above                            | In the variable                            | Copies                                        |
| `int[3]`, or a literal without a type                    | A pointer and a length                     | Copies                                        |
| `string`, `Array<T>`                                     | A pointer and a length; the data elsewhere | Needs `mv` or `.copy()`                       |
| `mv struct`, `List<T>`, `Map<K, V>` and other containers | In the variable; what they hold elsewhere  | Needs `mv` or `.copy()`                       |
| `Box<T>`, a trait's value                                | A pointer                                  | Needs `mv` or `.copy()`                       |
| `view string`, `view T`                                  | A pointer and a length                     | Copies the view, which still borrows the data |

A plain `struct` can't have a field that owns memory. Declare it `mv struct`, which says that it has one owner:

```
mv struct Person {
    mv string name
    var int age
}

var a = Person("Ann", 40)
var b = mv a              // `b` owns it now
var c = b.copy()          // a second person, with text of their own
// Console.write(a.name)  // Error: 'a' was moved
```

## When Things Are Freed

A value is freed, after its `#destroy` if it has one:

- at the end of the block its variable is in, also when that is left with `break`, `continue`, `return` or `try`
- when its variable or field gets another value
- at the end of the statement, if no variable holds it
- when what it's in is freed: a container frees its items, and a struct its fields

Variables are freed in the order they were declared in:

```
mv struct Noisy {
    var int id

    func #destroy = (ref self) {
        Console.write("-\{self.id} ")
    }
}

func run = () {
    var a = Noisy(1)
    var b = Noisy(2)
    a = Noisy(3)          // prints "-1 "
    Console.write("end ")
}                         // prints "-3 -2 "
run()
```

What was moved away isn't freed by the variable it was in. If only some of the ways through a function move it, the program keeps track of whether it was moved. To you, it's moved from there on.

Memory that global variables hold at the end of the program is left to the system. A `#destroy` of your own still runs for them, from the first global to the last.

## Borrowing

Using something without `mv` or `.copy()` borrows it. That costs nothing and doesn't change who owns it:

```
var names = ["Ann".copy(), "Bo".copy()]
var people = List<string>()
people.push("Cy".copy())

const same = names          // another name for the array
if people.length > 0 {
    const first = people.at(0)   // the text in the list
    Console.write("\{first} \{same.length}")
}
```

A borrow holds until what it shows changes, moves or is freed. Using it after that is an error:

```
func run = (ref List<string> people: people.length > 0) {
    const first = people.at(0)
    people.push("Di")
    Console.write(first)   // Error: 'first' was invalidated
}
```

Take a copy if you need it for longer (`people.at(0).copy()`), or read it again.

A borrow is of the whole owner. After `view l = person.label()`, any change to `person` ends `l`, whichever field it changes.

### Parameters

| Parameter       | The function can           | Afterwards, the caller              |
| --------------- | -------------------------- | ----------------------------------- |
| `string s`      | read it                    | still has it                        |
| `view string s` | read it, or a slice of it  | still has it                        |
| `ref string s`  | read it and change it      | has what the function left          |
| `mv string s`   | keep it, as it owns it now | can't use it, unless it gave a copy |

What a function returns with `out T` belongs to the caller. With `ref out T` or `out view T`, it's a borrow of one of the arguments.

### `ref` names

`const` and `var` names for something in a container can read it. To change it where it is, use `ref`:

```
mv struct Counter {
    mv string name
    var int count
}

var all = List<Counter>()
all.push(Counter("a", 0))
if all.length > 0 {
    ref c = all.at(0)
    c.count += 1
    Console.write("\{all.at(0).count}")   // 1
}
```

A `List` can move its items when it grows, so adding to it ends the names for its items. The items of a `StableList` never move, and names for them stay good while you add more.

### Views in structs

A struct can have `view` fields. It then borrows from whatever they show, wherever you put it: in a function's result, a list or an enum. Using it after that has changed or is gone is an error.

```
struct Line {
    var view string text
}

func first_line = (view string all, out Line) {
    var lines = all.split("\n")
    return Line(lines.next())
}
```

## Moving

`mv` gives a value to a new owner: a variable, a field, an item, or a function with a `mv` parameter. The old name can't be used until it gets a new value.

Something that has an owner inside of another can't just be taken out, as that would leave a hole. Put something else in its place with `swap`:

```
mv struct Writer {
    mv lines = List<string>()

    func take = (ref self, out List<string>) {
        return mv self.lines swap List<string>()
    }
}
```

`pop`, `remove` and the like take an item out of a container and give it to you.

Something you only borrow can't be moved: a parameter without `mv`, an item in a `for` loop, or what `at` gives. Copy it, or use `for mv`, which takes the items.

## `Box<T>`

A `Box<T>` owns a `T` in memory of its own. Use one where a type contains itself, which would otherwise have no size:

```
mv struct Node {
    var int value
    var Box<Node>? next
}
```

A `Box<T>?` that is `null` takes no more room than a pointer.

An object that is used from several places has one owner, and the others have a `WeakHandle<T>`. Its `get()` gives `null` once the object is gone. What it gives is a borrow that ends at anything which could free the object.

## Closures

A closure that is only called by the function you pass it to borrows what it uses. One that is kept (in a variable, a field, or a container) takes it: text, lists and anything else that owns memory move in, and something you only borrow has to be copied first. See [CLOSURE.md](CLOSURE.md).

## Tasks

A task started in an `async` block can borrow from around it, as the block waits for its tasks. What it borrows can't change until the block ends. Text is copied for the task. A task that nothing waits for has to own what it uses.

## Finding Mistakes in Your Use of Memory

The rules above rule out using memory that was freed, and freeing it twice. They can't tell that a list keeps growing. `nomen run --audit` says at the end what wasn't freed and where it was allocated, and `nomen run --trace` counts what each function allocates.

`unsafe` code and foreign functions are outside these rules. See [Unsafe Code](../SPEC.md#unsafe-code).

## How It's Laid Out

You only need this to read a program in a debugger, or to call foreign functions.

- **Text** is a pointer and a length, 16 bytes together. A zero byte follows the text, so that C can read it. A literal's text is in the program itself and never freed.
- **Arrays and views** are a pointer and a length too, also when the length is part of the type.
- **Structs** are their fields one after another, with the gaps C would have. Nothing is added to them.
- **Containers** hold their items themselves, not pointers to them: a `List<Point>` has its points side by side.
- **A trait's value** is a pointer to the object and one to the functions of its type.
- **`Box<T>`** is one pointer, and `Box<T>?` is that or 0.
