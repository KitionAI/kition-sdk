use kition_kit::axis::{Axis, AxisMove, CellRect, MoveKind, move_rectangle};

#[test]
fn maps_occupied_endpoints_on_the_named_axis() {
    use MoveKind::{Delete, Insert};
    let rect = CellRect { scope: "a".into(), rows: [2, 6], cols: [1, 3] };
    for (at, count, kind, rows) in [
        (6, 2, Insert, Some([2, 6])),
        (2, 3, Insert, Some([5, 9])),
        (4, 3, Insert, Some([2, 9])),
        (0, 2, Delete, Some([0, 4])),
        (3, 2, Delete, Some([2, 4])),
        (1, 3, Delete, Some([0, 3])),
        (4, 8, Delete, Some([2, 4])),
        (0, 6, Delete, None),
        (1, 6, Delete, Some([0, 1])),
    ] {
        let m = AxisMove { scope: "a".into(), axis: Axis::Rows, at, count, kind };
        assert_eq!(move_rectangle(&rect, &m).unwrap(), rows.map(|rows| CellRect { rows, ..rect.clone() }));
    }
    let mut m = AxisMove { scope: "b".into(), axis: Axis::Columns, at: 1, count: 3, kind: Insert };
    assert_eq!(move_rectangle(&rect, &m).unwrap(), Some(rect.clone()));
    m.scope = "a".into();
    assert_eq!(move_rectangle(&rect, &m).unwrap().unwrap().cols, [4, 6]);
    m.count = u32::MAX;
    assert!(move_rectangle(&rect, &m).is_err());
    m.count = 0;
    assert!(move_rectangle(&rect, &m).is_err());
}

#[test]
fn empty_or_invalid_intervals_are_distinct_from_a_collapsed_cell() {
    let rect = CellRect { scope: "a".into(), rows: [2, 5], cols: [1, 2] };
    let movement = AxisMove { scope: "a".into(), axis: Axis::Columns, at: 1, count: 1, kind: MoveKind::Delete };
    assert_eq!(move_rectangle(&rect, &movement).unwrap(), Some(CellRect { cols: [0, 1], ..rect.clone() }));
    assert_eq!(move_rectangle(&CellRect { rows: [2, 2], ..rect.clone() }, &movement).unwrap(), None);
    assert!(move_rectangle(&CellRect { cols: [2, 1], ..rect }, &movement).is_err());
}
