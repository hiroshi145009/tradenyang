// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Environment} from "../contracts/Environment.sol";

contract EnvironmentTest {
    function testVersion() public pure {
        require(Environment.version() == 1, "unexpected environment version");
    }
}
